-- الدرع الذكي | ملف إصلاح 002 — يُشغَّل بعد schema.sql، مرة واحدة، من SQL Editor.
-- لا ينشئ جداول جديدة: يضيف عمودًا واحدًا (join_code) ودوال RPC ويستبدل سياسات RLS.
-- آمن لإعادة التشغيل (idempotent).
-- ما يعالجه (تم إثباته باختبار محلي على Postgres):
--  1) مدير المعهد لم يكن يستطيع ربط ملفه بمعهده، فلا ينشئ دورات.
--  2) لا توجد طريقة لانضمام متدرب جديد إلى معهد.
--  3) المتدرب لا يستطيع تحديث تقدمه بعد أول حفظ، ولا حفظ نتيجته.
--  4) تسجيل/تقدم/نتائج يمكن أن تشير إلى دورة أو مستخدم من معهد آخر.

-- ───── رمز الانضمام (للمتدربين) ─────
alter table public.institutions add column if not exists join_code text;
update public.institutions set join_code = substr(replace(gen_random_uuid()::text, '-', ''), 1, 12) where join_code is null;
alter table public.institutions alter column join_code set default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
alter table public.institutions alter column join_code set not null;
create unique index if not exists idx_institutions_join_code on public.institutions(join_code);

-- ───── دوال مساعدة للتحقق من نطاق المعهد ─────
create or replace function public.course_in_my_institution(p_course uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.courses c
                 where c.id = p_course and c.institution_id = public.my_institution_id());
$$;

create or replace function public.user_in_my_institution(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p
                 where p.user_id = p_user and p.institution_id = public.my_institution_id());
$$;

create or replace function public.is_enrolled(p_course uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.enrollments e
                 where e.course_id = p_course and e.learner_user_id = p_user
                   and e.institution_id = public.my_institution_id() and e.status <> 'withdrawn');
$$;

-- ───── RPC: إنشاء معهد (يربط المالك بمعهده تلقائيًا) ─────
create or replace function public.create_institution(p_name text)
returns table (new_institution_id uuid, new_join_code text)
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_id uuid; v_code text; v_cur uuid;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_name is null or length(trim(p_name)) < 2 or length(p_name) > 120 then raise exception 'invalid_name'; end if;
  select p.institution_id into v_cur from public.profiles p where p.user_id = v_uid;
  if v_cur is not null then raise exception 'already_in_institution'; end if;
  insert into public.institutions (name, owner_user_id) values (trim(p_name), v_uid)
    returning public.institutions.id, public.institutions.join_code into v_id, v_code;
  insert into public.profiles (user_id, institution_id, role) values (v_uid, v_id, 'institution_admin')
    on conflict (user_id) do update set institution_id = excluded.institution_id, role = 'institution_admin', updated_at = now();
  return query select v_id, v_code;
end; $$;

-- ───── RPC: انضمام متدرب برمز المعهد ─────
create or replace function public.join_institution(p_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_inst uuid; v_cur uuid;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select institution_id into v_cur from public.profiles where user_id = v_uid;
  if v_cur is not null then raise exception 'already_in_institution'; end if;
  select id into v_inst from public.institutions where join_code = lower(trim(p_code));
  if v_inst is null then raise exception 'invalid_code'; end if;
  insert into public.profiles (user_id, institution_id, role) values (v_uid, v_inst, 'learner')
    on conflict (user_id) do update set institution_id = excluded.institution_id, role = 'learner', updated_at = now();
  return v_inst;
end; $$;

-- ───── RPC: تجديد رمز الانضمام (للمدير فقط) ─────
create or replace function public.rotate_join_code()
returns text language plpgsql security definer set search_path = '' as $$
declare v_inst uuid; v_code text;
begin
  select p.institution_id into v_inst from public.profiles p
   where p.user_id = auth.uid() and p.role = 'institution_admin';
  if v_inst is null then raise exception 'not_admin'; end if;
  v_code := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
  update public.institutions set join_code = v_code where id = v_inst;
  return v_code;
end; $$;

-- لا إنشاء مباشر للمعاهد من الواجهة؛ المسار الوحيد هو create_institution
drop policy if exists institutions_owner_insert on public.institutions;

-- ───── الملفات: الطاقم (مدير/مدرب) يرى ملفات مؤسسته ─────
drop policy if exists profiles_select_self_or_admin on public.profiles;
create policy profiles_select_self_or_admin on public.profiles for select to authenticated
using (user_id = auth.uid() or (institution_id = public.my_institution_id() and public.is_institution_staff()));

-- ───── التسجيلات: لا تسجيل إلا لدورة ومتدرب من نفس المعهد ─────
drop policy if exists enrollments_staff_manage on public.enrollments;
create policy enrollments_staff_manage on public.enrollments for all to authenticated
using (institution_id = public.my_institution_id() and public.is_institution_staff())
with check (institution_id = public.my_institution_id() and public.is_institution_staff()
            and public.course_in_my_institution(course_id) and public.user_in_my_institution(learner_user_id));

-- ───── التقدم: المتدرب يكتب تقدمه في دورة مسجّل بها فقط ─────
drop policy if exists progress_insert on public.learner_progress;
create policy progress_insert on public.learner_progress for insert to authenticated
with check (institution_id = public.my_institution_id() and learner_user_id = auth.uid()
            and public.is_enrolled(course_id, auth.uid()));
drop policy if exists progress_update on public.learner_progress;
create policy progress_update on public.learner_progress for update to authenticated
using (institution_id = public.my_institution_id() and learner_user_id = auth.uid())
with check (institution_id = public.my_institution_id() and learner_user_id = auth.uid()
            and public.is_enrolled(course_id, auth.uid()));

-- ───── النتائج: المتدرب يسجل نتيجته الخاصة، والطاقم يسجل لأي متدرب في معهده ─────
-- تنبيه: الدرجة تأتي من التطبيق، فهي سجل تدريبي وليست نتيجة معتمدة؛ الاعتماد الرسمي يحتاج احتسابًا على الخادم لاحقًا.
drop policy if exists results_insert on public.assessment_results;
create policy results_insert on public.assessment_results for insert to authenticated
with check (institution_id = public.my_institution_id()
            and (course_id is null or public.course_in_my_institution(course_id))
            and ((learner_user_id = auth.uid() and (course_id is null or public.is_enrolled(course_id, auth.uid())))
                 or (public.is_institution_staff() and public.user_in_my_institution(learner_user_id))));

-- ───── رمز الانضمام مخفي عن المتدربين والمدربين: يقرؤه المدير فقط عبر الدالة ─────
-- ملاحظة: بعد هذا لا تستخدم select('*') على institutions؛ اذكر الأعمدة. وأي عمود يُضاف لاحقًا يلزمه grant select.
create or replace function public.get_join_code()
returns text language sql stable security definer set search_path = '' as $$
  select i.join_code from public.institutions i
  join public.profiles p on p.institution_id = i.id
  where p.user_id = auth.uid() and p.role = 'institution_admin';
$$;
revoke select on public.institutions from authenticated, anon;
grant select (id, name, owner_user_id, created_at) on public.institutions to authenticated;

-- ───── الصلاحيات: الدوال للمسجّلين فقط ─────
revoke execute on function public.create_institution(text), public.join_institution(text), public.rotate_join_code(), public.get_join_code(),
  public.course_in_my_institution(uuid), public.user_in_my_institution(uuid), public.is_enrolled(uuid, uuid),
  public.my_institution_id(), public.is_institution_admin(), public.is_institution_staff() from public, anon;
grant execute on function public.create_institution(text), public.join_institution(text), public.rotate_join_code(), public.get_join_code(),
  public.course_in_my_institution(uuid), public.user_in_my_institution(uuid), public.is_enrolled(uuid, uuid),
  public.my_institution_id(), public.is_institution_admin(), public.is_institution_staff() to authenticated;

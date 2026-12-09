-- الدرع الذكي | ملف 003 — يُشغَّل بعد 002، مرة واحدة، من SQL Editor. آمن لإعادة التشغيل.
-- يعالج بندين:
--  (12) سلامة النتائج: لا يستطيع العميل ادعاء أن نتيجته «موثّقة»، ودالة تحتسب الدرجة على الخادم
--       من مفاتيح إجابات لا يراها العميل. إلى أن تُحمَّل المفاتيح تبقى كل النتائج «سجلًا تدريبيًا».
--  (13) التقدم العام (المفضلة، التحدي اليومي، المراجعة، أدوات الدرع الذكي) في جدول مستقل لا يتطلب دورة.
-- تنبيه: كُتب هذا الملف دون تشغيله على Postgres (لم تتوفر قاعدة محلية عند كتابته).
-- الاختبارات الجاهزة في tests/rls.test.mjs تغطيه؛ شغّل npm test قبل تشغيله على مشروعك.

-- ───── (12-أ) أعمدة التوثيق ─────
alter table public.assessment_results add column if not exists verified boolean not null default false;
alter table public.assessment_results add column if not exists source text not null default 'client';

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'assessment_results_source_chk') then
    alter table public.assessment_results
      add constraint assessment_results_source_chk check (source in ('client','server')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'assessment_results_score_le_max') then
    alter table public.assessment_results
      add constraint assessment_results_score_le_max check (score <= max_score) not valid;
  end if;
end $$;

-- لا يملك العميل صلاحية كتابة verified أو source: الإدراج المباشر بأعمدة محددة فقط.
-- (النتائج الموثّقة تُنشأ حصرًا عبر submit_graded_assessment أدناه.)
revoke insert on public.assessment_results from authenticated, anon;
grant insert (id, institution_id, course_id, learner_user_id, assessment_name, score, max_score, details, taken_at)
  on public.assessment_results to authenticated;

-- ───── (12-ب) مفاتيح الإجابات: لا يصل إليها العميل أبدًا ─────
create table if not exists public.assessment_keys (
  assessment_key text not null check (length(assessment_key) between 1 and 80),
  question_id    text not null check (length(question_id) between 1 and 80),
  correct_answer text not null,
  points         numeric(6,2) not null default 1 check (points > 0),
  primary key (assessment_key, question_id)
);
alter table public.assessment_keys enable row level security;
revoke all on public.assessment_keys from anon, authenticated;
-- لا سياسات عمدًا: لا قراءة ولا كتابة من الواجهة. تُحمَّل المفاتيح من SQL Editor بصلاحية المشروع.

-- ───── (12-ج) احتساب الدرجة على الخادم ─────
-- p_answers: كائن JSON من معرّف السؤال إلى الإجابة، مثل {"q1":"b","q2":"d"}
-- المعرّف p_id يمنع تكرار التسجيل عند إعادة المحاولة بعد انقطاع الشبكة.
create or replace function public.submit_graded_assessment(
  p_id uuid, p_assessment_key text, p_name text, p_course uuid, p_answers jsonb)
returns table (r_id uuid, r_score numeric, r_max numeric)
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_inst uuid;
  v_n int := 0;
  v_score numeric := 0;
  v_max numeric := 0;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_id is null then raise exception 'invalid_id'; end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then raise exception 'invalid_answers'; end if;

  select p.institution_id into v_inst from public.profiles p where p.user_id = v_uid;
  if v_inst is null then raise exception 'no_institution'; end if;

  if p_course is not null then
    if not (public.course_in_my_institution(p_course) and public.is_enrolled(p_course, v_uid)) then
      raise exception 'not_enrolled';
    end if;
  end if;

  select count(*),
         coalesce(sum(k.points), 0),
         coalesce(sum(case when (p_answers ->> k.question_id) = k.correct_answer then k.points else 0 end), 0)
    into v_n, v_max, v_score
    from public.assessment_keys k
   where k.assessment_key = p_assessment_key;

  if v_n = 0 then raise exception 'assessment_not_configured'; end if;

  insert into public.assessment_results
    (id, institution_id, course_id, learner_user_id, assessment_name, score, max_score, details, verified, source)
  values
    (p_id, v_inst, p_course, v_uid,
     left(coalesce(nullif(trim(p_name), ''), p_assessment_key), 200),
     v_score, v_max,
     jsonb_build_object('assessment_key', p_assessment_key, 'questions', v_n),
     true, 'server')
  on conflict (id) do nothing;

  return query select p_id, v_score, v_max;
end; $$;

revoke execute on function public.submit_graded_assessment(uuid, text, text, uuid, jsonb) from public, anon;
grant execute on function public.submit_graded_assessment(uuid, text, text, uuid, jsonb) to authenticated;

-- ───── (13) التقدم العام: يخص صاحبه وحده ─────
create table if not exists public.general_progress (
  learner_user_id uuid not null references auth.users(id) on delete cascade,
  item_key        text not null check (length(item_key) between 1 and 80),
  progress        jsonb not null default '{}'::jsonb check (octet_length(progress::text) <= 200000),
  updated_at      timestamptz not null default now(),
  primary key (learner_user_id, item_key)
);
alter table public.general_progress enable row level security;

drop policy if exists general_progress_select on public.general_progress;
create policy general_progress_select on public.general_progress for select to authenticated
using (learner_user_id = auth.uid());

drop policy if exists general_progress_insert on public.general_progress;
create policy general_progress_insert on public.general_progress for insert to authenticated
with check (learner_user_id = auth.uid());

drop policy if exists general_progress_update on public.general_progress;
create policy general_progress_update on public.general_progress for update to authenticated
using (learner_user_id = auth.uid()) with check (learner_user_id = auth.uid());

drop policy if exists general_progress_delete on public.general_progress;
create policy general_progress_delete on public.general_progress for delete to authenticated
using (learner_user_id = auth.uid());

revoke all on public.general_progress from anon;
grant select, insert, update, delete on public.general_progress to authenticated;

-- الدرع الذكي | ملف 005 — تقوية أمان تقارير السلامة. يُشغَّل بعد 004 مرة واحدة. آمن لإعادة التشغيل.
-- يعالج:
--  (1) الدور الافتراضي: كل من ينضم برمز المعهد كان يصبح «مفتشًا».
--  (2) إدراج تقرير بحالة متقدمة (approved) مباشرة لتجاوز مسار الاعتماد.
--  (3) سجل الاعتماد: إدراج يدوي مزوَّر (الـtrigger يكتبه وحده).
--  (4) المتدرب لا يرى التقارير لكنه كان يرى ملاحظاتها وصورها واعتماداتها.
--  (5) تعديل محتوى التقرير والملاحظات بعد الإرسال/الاعتماد، وتغيير created_by.
-- تنبيه: واجهة public/safety-reports.js عُدّلت لتنشئ التقرير مسودة ثم ترسله بعد حفظ الملاحظة والصور.
--        شغّل هذا الملف مع نشر النسخة الجديدة من الواجهة معًا.

-- ───── (1) الدور الافتراضي ─────
alter table public.profiles alter column safety_role set default 'trainee';
-- المتدربون الحاليون الذين أخذوا القيمة الافتراضية القديمة. المدراء يُحسبون safety_manager تلقائيًا
-- والمدربون لا يُمسّون. راجع القائمة إن كنت عيّنت متدربًا مفتشًا عمدًا فأعد تعيينه بعد التشغيل.
update public.profiles set safety_role = 'trainee'
 where role = 'learner' and safety_role = 'inspector';

-- ───── دوال مساعدة ─────
create or replace function public.safety_can_see_report(p_report uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.safety_reports r
     where r.id = p_report
       and r.institution_id = public.my_institution_id()
       and (public.safety_my_role() <> 'trainee' or r.created_by = auth.uid()));
$$;

-- نسخة نصية للتخزين: مسار الملف قد يكون غير صالح فلا نحوّله إلى uuid.
create or replace function public.safety_can_see_report_text(p_report text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.safety_reports r
     where r.id::text = p_report
       and r.institution_id = public.my_institution_id()
       and (public.safety_my_role() <> 'trainee' or r.created_by = auth.uid()));
$$;

-- المنشئ يعدّل ملاحظات تقريره ويضيف صوره فقط وهو مسودة أو معاد للتعديل.
create or replace function public.safety_is_my_open_report(p_report uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.safety_reports r
     where r.id = p_report
       and r.institution_id = public.my_institution_id()
       and r.created_by = auth.uid()
       and r.status in ('draft','returned'));
$$;

revoke execute on function public.safety_can_see_report(uuid), public.safety_can_see_report_text(text),
  public.safety_is_my_open_report(uuid) from public, anon;
grant execute on function public.safety_can_see_report(uuid), public.safety_can_see_report_text(text),
  public.safety_is_my_open_report(uuid) to authenticated;

-- ───── (2) الإدراج: مسودة أو مُرسل فقط ─────
drop policy if exists safety_reports_insert on public.safety_reports;
create policy safety_reports_insert on public.safety_reports for insert to authenticated
with check (institution_id = public.my_institution_id()
            and created_by = auth.uid()
            and status in ('draft','submitted')
            and reviewed_by is null and approved_by is null
            and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'));

-- ───── (5) تحديث التقرير: المنشئ فقط وهو مسودة/معاد؛ المراجع والمدير للانتقال بين الحالات ─────
drop policy if exists safety_reports_update on public.safety_reports;
create policy safety_reports_update on public.safety_reports for update to authenticated
using (institution_id = public.my_institution_id()
       and (public.safety_can_review() or public.safety_can_manage()
            or (created_by = auth.uid() and status in ('draft','returned'))))
with check (institution_id = public.my_institution_id());

-- حارس الانتقال + ثبات الحقول + قفل المحتوى بعد الإرسال
create or replace function public.safety_guard_report_transition()
returns trigger language plpgsql security definer set search_path = public as $$
declare r text := public.safety_my_role();
begin
  if new.institution_id is distinct from old.institution_id
     or new.created_by is distinct from old.created_by
     or new.report_no is distinct from old.report_no then
    raise exception 'safety_immutable_field';
  end if;

  -- المراجِع والمعتمِد يُسجَّلان من الخادم فقط
  new.reviewed_by := old.reviewed_by;
  new.approved_by := old.approved_by;

  -- المحتوى لا يتغير إلا في المسودة أو بعد الإعادة للتعديل
  if old.status not in ('draft','returned')
     and (new.report_type, new.site_id, new.inspection_at, new.activity, new.exact_location, new.summary)
         is distinct from
         (old.report_type, old.site_id, old.inspection_at, old.activity, old.exact_location, old.summary) then
    raise exception 'safety_report_locked';
  end if;

  if new.status is distinct from old.status then
    if old.status = 'draft' and new.status = 'submitted' and r in ('inspector','safety_supervisor','safety_manager')
       and old.created_by = auth.uid() then
      null;
    elsif old.status = 'submitted' and new.status in ('reviewed','returned') and r in ('safety_supervisor','safety_manager') then
      new.reviewed_by := auth.uid();
    elsif old.status = 'reviewed' and new.status = 'approved' and r in ('safety_manager','facility_manager') then
      new.approved_by := auth.uid();
    elsif old.status = 'approved' and new.status = 'closed' and r in ('safety_manager','facility_manager') then
      null;
    elsif old.status = 'returned' and new.status = 'submitted' and r in ('inspector','safety_supervisor','safety_manager') then
      null;
    else
      raise exception 'safety_transition_not_allowed';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- ───── الملاحظات: إدراج للمنشئ على تقرير مفتوح؛ تعديل المحتوى مقفل بعد الإرسال ─────
drop policy if exists safety_findings_select on public.safety_findings;
create policy safety_findings_select on public.safety_findings for select to authenticated
using (institution_id = public.my_institution_id() and public.safety_can_see_report(report_id));

drop policy if exists safety_findings_insert on public.safety_findings;
create policy safety_findings_insert on public.safety_findings for insert to authenticated
with check (institution_id = public.my_institution_id()
            and public.safety_is_my_open_report(report_id)
            and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'));

-- التحديث يبقى لمسار المعالجة (الحالة والمسؤول والموعد) لأي مفتش في المعهد.
drop policy if exists safety_findings_update on public.safety_findings;
create policy safety_findings_update on public.safety_findings for update to authenticated
using (institution_id = public.my_institution_id()
       and public.safety_can_see_report(report_id)
       and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'))
with check (institution_id = public.my_institution_id());

create or replace function public.safety_guard_finding_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare st text;
begin
  if new.report_id is distinct from old.report_id or new.institution_id is distinct from old.institution_id then
    raise exception 'safety_immutable_field';
  end if;
  select r.status into st from public.safety_reports r where r.id = old.report_id;
  if st not in ('draft','returned')
     and (new.title, new.description, new.severity, new.corrective_action, new.ai_suggestion)
         is distinct from
         (old.title, old.description, old.severity, old.corrective_action, old.ai_suggestion) then
    raise exception 'safety_finding_locked';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists safety_finding_update_guard on public.safety_findings;
create trigger safety_finding_update_guard before update on public.safety_findings
for each row execute function public.safety_guard_finding_update();

-- ───── الصور ─────
drop policy if exists safety_photos_select on public.safety_report_photos;
create policy safety_photos_select on public.safety_report_photos for select to authenticated
using (institution_id = public.my_institution_id() and public.safety_can_see_report(report_id));

drop policy if exists safety_photos_insert on public.safety_report_photos;
create policy safety_photos_insert on public.safety_report_photos for insert to authenticated
with check (institution_id = public.my_institution_id()
            and uploaded_by = auth.uid()
            and public.safety_is_my_open_report(report_id)
            and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager')
            and storage_path like institution_id::text || '/' || report_id::text || '/' || finding_id::text || '/%');

-- ───── (3) سجل الاعتماد: يكتبه الـtrigger فقط ─────
drop policy if exists safety_approvals_insert on public.safety_approvals;
revoke insert, update, delete on public.safety_approvals from authenticated, anon;

drop policy if exists safety_approvals_select on public.safety_approvals;
create policy safety_approvals_select on public.safety_approvals for select to authenticated
using (institution_id = public.my_institution_id() and public.safety_can_see_report(report_id));

-- ───── (4) التخزين: القراءة تتبع صلاحية رؤية التقرير (المسار: المعهد/التقرير/الملاحظة/الملف) ─────
drop policy if exists safety_evidence_read on storage.objects;
create policy safety_evidence_read on storage.objects for select to authenticated
using (bucket_id = 'safety-evidence'
       and (storage.foldername(name))[1] = public.my_institution_id()::text
       and public.safety_can_see_report_text((storage.foldername(name))[2]));

drop policy if exists safety_evidence_insert on storage.objects;
create policy safety_evidence_insert on storage.objects for insert to authenticated
with check (bucket_id = 'safety-evidence'
            and (storage.foldername(name))[1] = public.my_institution_id()::text
            and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager')
            and exists (select 1 from public.safety_reports r
                         where r.id::text = (storage.foldername(name))[2]
                           and r.institution_id = public.my_institution_id()
                           and r.created_by = auth.uid()
                           and r.status in ('draft','returned')));

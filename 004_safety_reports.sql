-- الدرع الذكي: نظام تقارير وفحص السلامة — يشغّل بعد schema.sql و002 و003.
-- آمن لإعادة التشغيل. لا يحتوي على مفاتيح خدمة أو بيانات اعتماد.

alter table public.profiles
  add column if not exists safety_role text not null default 'inspector'
  check (safety_role in ('inspector','safety_supervisor','safety_manager','facility_manager','trainee'));

create or replace function public.safety_my_role()
returns text language sql stable security definer set search_path = public as $$
  select case when p.role = 'institution_admin' then 'safety_manager'
    else coalesce(p.safety_role, 'inspector') end
  from public.profiles p where p.user_id = auth.uid() limit 1;
$$;

create or replace function public.safety_can_manage()
returns boolean language sql stable security definer set search_path = public as $$
  select public.safety_my_role() in ('safety_manager','facility_manager');
$$;
create or replace function public.safety_can_review()
returns boolean language sql stable security definer set search_path = public as $$
  select public.safety_my_role() in ('safety_supervisor','safety_manager');
$$;

create table if not exists public.safety_sites (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  parent_id uuid,
  level text not null check (level in ('facility','branch','building','department')),
  name text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (institution_id, id),
  constraint safety_site_parent_same_institution foreign key (institution_id, parent_id)
    references public.safety_sites(institution_id, id) on delete restrict
);

create table if not exists public.safety_reports (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  site_id uuid,
  report_no text,
  report_type text not null check (report_type in ('photo','routine','corrective','followup','incident')),
  status text not null default 'draft' check (status in ('draft','submitted','returned','reviewed','approved','closed')),
  inspection_at timestamptz not null default now(),
  activity text,
  exact_location text,
  summary text,
  review_note text,
  created_by uuid not null references auth.users(id) on delete restrict,
  reviewed_by uuid references auth.users(id) on delete set null,
  approved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (institution_id, id),
  constraint safety_report_site_same_institution foreign key (institution_id, site_id)
    references public.safety_sites(institution_id, id) on delete restrict
);

create table if not exists public.safety_findings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  report_id uuid not null references public.safety_reports(id) on delete cascade,
  title text not null,
  description text not null,
  severity text not null check (severity in ('critical','high','medium','low')),
  corrective_action text,
  responsible_label text,
  responsible_user_id uuid references auth.users(id) on delete set null,
  due_at timestamptz,
  status text not null default 'open' check (status in ('open','in_progress','resolved','verified','closed')),
  ai_suggestion jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (institution_id, id),
  constraint safety_finding_report_same_institution foreign key (institution_id, report_id)
    references public.safety_reports(institution_id, id) on delete cascade
);

create table if not exists public.safety_report_photos (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  report_id uuid not null references public.safety_reports(id) on delete cascade,
  finding_id uuid not null references public.safety_findings(id) on delete cascade,
  storage_path text not null,
  caption text,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(storage_path),
  constraint safety_photo_report_same_institution foreign key (institution_id, report_id)
    references public.safety_reports(institution_id, id) on delete cascade,
  constraint safety_photo_finding_same_institution foreign key (institution_id, finding_id)
    references public.safety_findings(institution_id, id) on delete cascade
);

create table if not exists public.safety_approvals (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  report_id uuid not null references public.safety_reports(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  actor_role text,
  action text not null,
  action_label text not null,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists public.safety_notifications (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  report_id uuid references public.safety_reports(id) on delete cascade,
  title text not null,
  body text not null,
  channel text not null default 'in_app' check (channel in ('in_app','email')),
  sent_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.safety_sla_rules (
  institution_id uuid not null references public.institutions(id) on delete cascade,
  severity text not null check (severity in ('critical','high','medium','low')),
  response_hours integer check (response_hours is null or response_hours > 0),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (institution_id, severity)
);


create sequence if not exists public.safety_report_no_seq;
create or replace function public.safety_assign_report_no()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.report_no is null or btrim(new.report_no) = '' then
    new.report_no := 'OSH-' || to_char(now(),'YYYYMM') || '-' || lpad(nextval('public.safety_report_no_seq')::text,6,'0');
  end if;
  return new;
end;
$$;
drop trigger if exists safety_report_number on public.safety_reports;
create trigger safety_report_number before insert on public.safety_reports
for each row execute function public.safety_assign_report_no();

create index if not exists idx_safety_reports_institution_created on public.safety_reports(institution_id, created_at desc);
create index if not exists idx_safety_reports_status on public.safety_reports(institution_id, status);
create index if not exists idx_safety_findings_report on public.safety_findings(report_id);
create index if not exists idx_safety_findings_due on public.safety_findings(institution_id, due_at) where status not in ('resolved','verified','closed');
create index if not exists idx_safety_notifications_user on public.safety_notifications(user_id, created_at desc);

alter table public.safety_sites enable row level security;
alter table public.safety_reports enable row level security;
alter table public.safety_findings enable row level security;
alter table public.safety_report_photos enable row level security;
alter table public.safety_approvals enable row level security;
alter table public.safety_notifications enable row level security;
alter table public.safety_sla_rules enable row level security;

-- عزل كامل حسب المؤسسة. مدير المنشأة/السلامة يدير هيكل المواقع وقواعد المدد.
drop policy if exists safety_sites_select on public.safety_sites;
create policy safety_sites_select on public.safety_sites for select to authenticated
using (institution_id = public.my_institution_id());
drop policy if exists safety_sites_manage on public.safety_sites;
create policy safety_sites_manage on public.safety_sites for all to authenticated
using (institution_id = public.my_institution_id() and public.safety_can_manage())
with check (institution_id = public.my_institution_id() and public.safety_can_manage());

drop policy if exists safety_reports_select on public.safety_reports;
create policy safety_reports_select on public.safety_reports for select to authenticated
using (institution_id = public.my_institution_id() and (public.safety_my_role() <> 'trainee' or created_by = auth.uid()));
drop policy if exists safety_reports_insert on public.safety_reports;
create policy safety_reports_insert on public.safety_reports for insert to authenticated
with check (institution_id = public.my_institution_id() and created_by = auth.uid() and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'));
drop policy if exists safety_reports_update on public.safety_reports;
create policy safety_reports_update on public.safety_reports for update to authenticated
using (institution_id = public.my_institution_id() and (public.safety_can_review() or public.safety_can_manage() or created_by = auth.uid()))
with check (institution_id = public.my_institution_id());

drop policy if exists safety_findings_select on public.safety_findings;
create policy safety_findings_select on public.safety_findings for select to authenticated
using (institution_id = public.my_institution_id());
drop policy if exists safety_findings_insert on public.safety_findings;
create policy safety_findings_insert on public.safety_findings for insert to authenticated
with check (institution_id = public.my_institution_id() and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'));
drop policy if exists safety_findings_update on public.safety_findings;
create policy safety_findings_update on public.safety_findings for update to authenticated
using (institution_id = public.my_institution_id() and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'))
with check (institution_id = public.my_institution_id());

drop policy if exists safety_photos_select on public.safety_report_photos;
create policy safety_photos_select on public.safety_report_photos for select to authenticated
using (institution_id = public.my_institution_id());
drop policy if exists safety_photos_insert on public.safety_report_photos;
create policy safety_photos_insert on public.safety_report_photos for insert to authenticated
with check (institution_id = public.my_institution_id() and uploaded_by = auth.uid());
drop policy if exists safety_approvals_select on public.safety_approvals;
create policy safety_approvals_select on public.safety_approvals for select to authenticated
using (institution_id = public.my_institution_id());
drop policy if exists safety_approvals_insert on public.safety_approvals;
create policy safety_approvals_insert on public.safety_approvals for insert to authenticated
with check (institution_id = public.my_institution_id() and actor_id = auth.uid() and public.safety_my_role() in ('safety_supervisor','safety_manager','facility_manager'));

drop policy if exists safety_notifications_select on public.safety_notifications;
create policy safety_notifications_select on public.safety_notifications for select to authenticated
using (institution_id = public.my_institution_id() and user_id = auth.uid());
drop policy if exists safety_notifications_update on public.safety_notifications;
create policy safety_notifications_update on public.safety_notifications for update to authenticated
using (institution_id = public.my_institution_id() and user_id = auth.uid())
with check (institution_id = public.my_institution_id() and user_id = auth.uid());
drop policy if exists safety_sla_select on public.safety_sla_rules;
create policy safety_sla_select on public.safety_sla_rules for select to authenticated
using (institution_id = public.my_institution_id());
drop policy if exists safety_sla_manage on public.safety_sla_rules;
create policy safety_sla_manage on public.safety_sla_rules for all to authenticated
using (institution_id = public.my_institution_id() and public.safety_can_manage())
with check (institution_id = public.my_institution_id() and public.safety_can_manage());

-- لا يمكن تجاوز مسار الاعتماد بتغيير الحالة من المتصفح.
create or replace function public.safety_guard_report_transition()
returns trigger language plpgsql security definer set search_path = public as $$
declare r text := public.safety_my_role();
begin
  if new.status is distinct from old.status then
    if old.status = 'submitted' and new.status in ('reviewed','returned') and r in ('safety_supervisor','safety_manager') then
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
drop trigger if exists safety_report_transition_guard on public.safety_reports;
create trigger safety_report_transition_guard before update on public.safety_reports
for each row execute function public.safety_guard_report_transition();

create or replace function public.safety_audit_report_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare label text;
begin
  if tg_op = 'INSERT' then
    insert into public.safety_approvals(institution_id,report_id,actor_id,actor_role,action,action_label)
    values(new.institution_id,new.id,auth.uid(),public.safety_my_role(),'created','إنشاء التقرير');
    return new;
  end if;
  if new.status is distinct from old.status then
    label := case new.status when 'submitted' then 'إرسال للمراجعة' when 'reviewed' then 'اعتماد المراجعة' when 'returned' then 'إعادة للتعديل' when 'approved' then 'الاعتماد النهائي' when 'closed' then 'إغلاق التقرير' else new.status end;
    insert into public.safety_approvals(institution_id,report_id,actor_id,actor_role,action,action_label,note)
    values(new.institution_id,new.id,auth.uid(),public.safety_my_role(),new.status,label,new.review_note);
    insert into public.safety_notifications(institution_id,user_id,report_id,title,body)
    values(new.institution_id,new.created_by,new.id,'تحديث تقرير السلامة', 'تم تحديث حالة التقرير إلى: ' || label);
  end if;
  return new;
end;
$$;
drop trigger if exists safety_report_audit on public.safety_reports;
create trigger safety_report_audit after insert or update on public.safety_reports
for each row execute function public.safety_audit_report_change();

create or replace function public.safety_set_due_date()
returns trigger language plpgsql security definer set search_path = public as $$
declare hrs integer;
begin
  if new.due_at is null then
    select response_hours into hrs from public.safety_sla_rules
    where institution_id = new.institution_id and severity = new.severity;
    if hrs is not null then new.due_at := now() + make_interval(hours => hrs); end if;
  end if;
  return new;
end;
$$;
drop trigger if exists safety_finding_due_date on public.safety_findings;
create trigger safety_finding_due_date before insert on public.safety_findings
for each row execute function public.safety_set_due_date();

-- مساحة خاصة: المسار يبدأ بمعرّف المؤسسة ولا تُتاح الصور للعامة.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('safety-evidence','safety-evidence',false,10485760,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false, file_size_limit=10485760, allowed_mime_types=array['image/jpeg','image/png','image/webp'];

drop policy if exists safety_evidence_read on storage.objects;
create policy safety_evidence_read on storage.objects for select to authenticated
using (bucket_id='safety-evidence' and (storage.foldername(name))[1] = public.my_institution_id()::text);
drop policy if exists safety_evidence_insert on storage.objects;
create policy safety_evidence_insert on storage.objects for insert to authenticated
with check (bucket_id='safety-evidence' and (storage.foldername(name))[1] = public.my_institution_id()::text and public.safety_my_role() in ('inspector','safety_supervisor','safety_manager'));
drop policy if exists safety_evidence_delete on storage.objects;
create policy safety_evidence_delete on storage.objects for delete to authenticated
using (bucket_id='safety-evidence' and (storage.foldername(name))[1] = public.my_institution_id()::text and public.safety_can_manage());

comment on table public.safety_reports is 'تقارير السلامة متعددة الأنواع مع مسار مراجعة واعتماد';
comment on table public.safety_report_photos is 'بيانات الصور المخزنة في bucket خاص safety-evidence';
comment on table public.safety_sla_rules is 'مدد المعالجة بالساعات لكل مستوى خطورة؛ يضبطها مدير السلامة لكل مؤسسة';

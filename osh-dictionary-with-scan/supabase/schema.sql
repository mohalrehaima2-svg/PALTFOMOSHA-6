-- الدرع الذكي | مخطط المرحلة المؤسسية الأولية لـ Supabase
-- شغّل الملف كاملًا مرة واحدة من Supabase Dashboard > SQL Editor.
-- لا يحتوي هذا الملف على مفاتيح سرية. فعّل RLS قبل إدخال بيانات حقيقية.

create extension if not exists pgcrypto;

create table if not exists public.institutions (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  institution_id uuid references public.institutions(id) on delete set null,
  full_name text,
  role text not null default 'learner' check (role in ('institution_admin','trainer','learner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  title text not null,
  description text,
  status text not null default 'draft' check (status in ('draft','published','archived')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.enrollments (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  course_id uuid not null references public.courses(id) on delete cascade,
  learner_user_id uuid not null references auth.users(id) on delete cascade,
  enrolled_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active','completed','withdrawn')),
  unique (course_id, learner_user_id)
);

create table if not exists public.learner_progress (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  course_id uuid not null references public.courses(id) on delete cascade,
  learner_user_id uuid not null references auth.users(id) on delete cascade,
  item_key text not null,
  progress jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (course_id, learner_user_id, item_key)
);

create table if not exists public.assessment_results (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  course_id uuid references public.courses(id) on delete set null,
  learner_user_id uuid not null references auth.users(id) on delete cascade,
  assessment_name text not null,
  score numeric(6,2) not null check (score >= 0),
  max_score numeric(6,2) not null check (max_score > 0),
  details jsonb not null default '{}'::jsonb,
  taken_at timestamptz not null default now()
);

create index if not exists idx_profiles_institution on public.profiles(institution_id);
create index if not exists idx_courses_institution on public.courses(institution_id);
create index if not exists idx_enrollments_learner on public.enrollments(learner_user_id);
create index if not exists idx_progress_learner on public.learner_progress(learner_user_id);
create index if not exists idx_results_learner on public.assessment_results(learner_user_id);

-- ينشئ ملفًا مهنيًا تلقائيًا لكل حساب جديد.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- دوال مساعدة آمنة لتجنب سياسات RLS المتداخلة على profiles.
create or replace function public.my_institution_id()
returns uuid language sql stable security definer set search_path = public as $$
  select institution_id from public.profiles where user_id = auth.uid() limit 1;
$$;

create or replace function public.is_institution_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.role = 'institution_admin' and p.institution_id is not null
  ) or exists (
    select 1 from public.institutions i where i.owner_user_id = auth.uid()
  );
$$;

create or replace function public.is_institution_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.role in ('institution_admin','trainer') and p.institution_id is not null
  ) or exists (
    select 1 from public.institutions i where i.owner_user_id = auth.uid()
  );
$$;

alter table public.institutions enable row level security;
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.enrollments enable row level security;
alter table public.learner_progress enable row level security;
alter table public.assessment_results enable row level security;

-- المؤسسات: المالك فقط يرى ويدير مؤسسته.
drop policy if exists institutions_owner_select on public.institutions;
create policy institutions_owner_select on public.institutions for select to authenticated
using (owner_user_id = auth.uid() or id = public.my_institution_id());
drop policy if exists institutions_owner_insert on public.institutions;
create policy institutions_owner_insert on public.institutions for insert to authenticated
with check (owner_user_id = auth.uid());
drop policy if exists institutions_owner_update on public.institutions;
create policy institutions_owner_update on public.institutions for update to authenticated
using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());

-- الملف الشخصي: المستخدم يقرأ ملفه، وإدارة المعهد تقرأ ملفات مؤسستها.
drop policy if exists profiles_select_self_or_admin on public.profiles;
create policy profiles_select_self_or_admin on public.profiles for select to authenticated
using (user_id = auth.uid() or (institution_id = public.my_institution_id() and public.is_institution_admin()));
drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles for update to authenticated
using (user_id <> auth.uid() and institution_id = public.my_institution_id() and public.is_institution_admin())
with check (user_id <> auth.uid() and institution_id = public.my_institution_id());

-- الدورات: أعضاء المؤسسة يقرؤون المنشور، والمدير/المدرب يديرون دورات مؤسستهم.
drop policy if exists courses_member_select on public.courses;
create policy courses_member_select on public.courses for select to authenticated
using (institution_id = public.my_institution_id() and (status = 'published' or public.is_institution_staff()));
drop policy if exists courses_staff_insert on public.courses;
create policy courses_staff_insert on public.courses for insert to authenticated
with check (institution_id = public.my_institution_id() and public.is_institution_staff());
drop policy if exists courses_staff_update on public.courses;
create policy courses_staff_update on public.courses for update to authenticated
using (institution_id = public.my_institution_id() and public.is_institution_staff())
with check (institution_id = public.my_institution_id() and public.is_institution_staff());
drop policy if exists courses_staff_delete on public.courses;
create policy courses_staff_delete on public.courses for delete to authenticated
using (institution_id = public.my_institution_id() and public.is_institution_staff());

-- التسجيلات: المتدرب يرى تسجيلاته، وطاقم المعهد يدير تسجيلات المؤسسة.
drop policy if exists enrollments_select on public.enrollments;
create policy enrollments_select on public.enrollments for select to authenticated
using (institution_id = public.my_institution_id() and (learner_user_id = auth.uid() or public.is_institution_staff()));
drop policy if exists enrollments_staff_manage on public.enrollments;
create policy enrollments_staff_manage on public.enrollments for all to authenticated
using (institution_id = public.my_institution_id() and public.is_institution_staff())
with check (institution_id = public.my_institution_id() and public.is_institution_staff());

-- التقدم: المتدرب يدير تقدمه الشخصي في دوراته، والطاقم يتابع تقدم المؤسسة.
drop policy if exists progress_select on public.learner_progress;
create policy progress_select on public.learner_progress for select to authenticated
using (institution_id = public.my_institution_id() and (learner_user_id = auth.uid() or public.is_institution_staff()));
drop policy if exists progress_insert on public.learner_progress;
create policy progress_insert on public.learner_progress for insert to authenticated
with check (institution_id = public.my_institution_id() and learner_user_id = auth.uid());
drop policy if exists progress_update on public.learner_progress;
create policy progress_update on public.learner_progress for update to authenticated
using (institution_id = public.my_institution_id() and (learner_user_id = auth.uid() or public.is_institution_staff()))
with check (institution_id = public.my_institution_id() and public.is_institution_staff());

-- النتائج: المتدرب يرى نتائجه فقط، والطاقم يرى نتائج المؤسسة.
drop policy if exists results_select on public.assessment_results;
create policy results_select on public.assessment_results for select to authenticated
using (institution_id = public.my_institution_id() and (learner_user_id = auth.uid() or public.is_institution_staff()));
drop policy if exists results_insert on public.assessment_results;
create policy results_insert on public.assessment_results for insert to authenticated
with check (institution_id = public.my_institution_id() and public.is_institution_staff());

-- لا توجد سياسة حذف لنتائج التقييم من الواجهة حفاظًا على السجل.

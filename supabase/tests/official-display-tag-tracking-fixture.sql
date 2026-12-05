-- Disposable PostgreSQL only. No production credentials or customer data.
-- Roles are cluster-wide; another fixture in the same CI service may already have created them.
do $$begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end$$;
create table public.branches(id uuid primary key,branch_code text not null unique,branch_name text not null,status text not null default 'ACTIVE');
create table public.user_profiles(id uuid primary key,role_key text not null,branch_id uuid references public.branches,is_active boolean not null,must_change_password boolean not null,session_version bigint not null);
create table public.app_sessions(id uuid primary key,user_id uuid not null references user_profiles,session_version bigint not null,revoked_at timestamptz,expires_at timestamptz not null,last_activity_at timestamptz not null,remember_device boolean not null);
create table public.security_audit_logs(id bigint generated always as identity primary key,actor_user_id uuid,branch_id uuid,event_category text not null,action text not null,target_identifier text not null,outcome text not null check(outcome in ('SUCCESS','DENIED','WARNING','INFO')),message text not null,metadata jsonb not null);
grant select on public.branches,public.user_profiles,public.app_sessions to service_role;
grant insert on public.security_audit_logs to service_role;
insert into public.branches values
 ('10000000-0000-4000-8000-000000000001','STG','Santiago','ACTIVE'),
 ('10000000-0000-4000-8000-000000000002','CAU','Cauayan','ACTIVE'),
 ('10000000-0000-4000-8000-000000000003','OLD','Closed','INACTIVE');
-- 1 system admin, 2 STG branch admin, 3 STG branch user, 4 CAU branch user, 5 system viewer
insert into public.user_profiles values
 ('00000000-0000-4000-8000-000000000001','SYSTEM_ADMIN',null,true,false,1),
 ('00000000-0000-4000-8000-000000000002','BRANCH_ADMIN','10000000-0000-4000-8000-000000000001',true,false,1),
 ('00000000-0000-4000-8000-000000000003','BRANCH_USER','10000000-0000-4000-8000-000000000001',true,false,1),
 ('00000000-0000-4000-8000-000000000004','BRANCH_USER','10000000-0000-4000-8000-000000000002',true,false,1),
 ('00000000-0000-4000-8000-000000000005','SYSTEM_VIEWER',null,true,false,1);
insert into public.app_sessions select ('00000000-0000-4000-8000-00000000001'||right(id::text,1))::uuid,id,1,null,now()+interval '1 day',now(),false from public.user_profiles;

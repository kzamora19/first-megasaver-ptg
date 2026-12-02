-- Disposable PostgreSQL only. No production credentials or customer data.
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.user_profiles(id uuid primary key, role_key text not null,is_active boolean not null,must_change_password boolean not null,session_version bigint not null);
create table public.app_sessions(id uuid primary key,user_id uuid not null references user_profiles,session_version bigint not null,revoked_at timestamptz,expires_at timestamptz not null,last_activity_at timestamptz not null,remember_device boolean not null);
create table public.product_master(id uuid primary key default gen_random_uuid(),barcode text not null unique,description text not null,brand text not null,category text not null,sub_category text not null,source_file text not null,imported_at timestamptz not null,updated_at timestamptz not null);
create table public.security_audit_logs(id bigint generated always as identity primary key,actor_user_id uuid,branch_id uuid,event_category text not null,action text not null,target_identifier text not null,outcome text not null check(outcome in ('SUCCESS','DENIED','WARNING','INFO')),message text not null,metadata jsonb not null);
grant select on public.user_profiles,public.app_sessions to service_role;
grant select,insert,update on public.product_master to service_role;
grant insert on public.security_audit_logs to service_role;
insert into public.user_profiles values
 ('00000000-0000-4000-8000-000000000001','SYSTEM_ADMIN',true,false,1),
 ('00000000-0000-4000-8000-000000000002','BRANCH_ADMIN',true,false,1);
insert into public.app_sessions values
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001',1,null,now()+interval '1 day',now(),false),
 ('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000002',1,null,now()+interval '1 day',now(),false);

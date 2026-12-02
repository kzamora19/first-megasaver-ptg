-- Disposable local Auth/PostgREST fixture, not a production migration.
-- These tables mirror the relevant official access/backup columns only.
begin;
create table public.branches(id uuid primary key default gen_random_uuid(),branch_code text not null unique,status text not null default 'ACTIVE',operational_status text not null default 'ON');
create table public.user_profiles(id uuid primary key references auth.users(id) on delete cascade,role_key text not null,legacy_role text not null,display_name text not null,is_active boolean not null default true,must_change_password boolean not null default false,session_version bigint not null default 1);
create table public.app_sessions(id uuid primary key default gen_random_uuid(),user_id uuid not null references public.user_profiles(id),branch_id uuid references public.branches(id),session_version bigint not null,remember_device boolean not null default false,expires_at timestamptz not null,last_activity_at timestamptz not null default now(),revoked_at timestamptz);
create table public.ptg_studio_access_tickets(ticket_hash char(64) primary key,studio_id text not null,user_id uuid not null references public.user_profiles(id),app_session_id uuid not null references public.app_sessions(id),expires_at timestamptz not null,revoked_at timestamptz,redeemed_at timestamptz);
create table public.ptg_studio_proof_sessions(id uuid primary key default gen_random_uuid(),studio_id text not null,user_id uuid not null references public.user_profiles(id),app_session_id uuid not null references public.app_sessions(id),public_jwk jsonb not null,challenge_hash char(64) not null,challenge_expires_at timestamptz not null,expires_at timestamptz not null,revoked_at timestamptz);
create table public.ptg_studio_cloud_backups(studio_id text not null,owner_ptg_id uuid not null references public.user_profiles(id),record_key text not null,iv text not null,encrypted text not null,version integer not null default 1,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),primary key(studio_id,owner_ptg_id,record_key));
create table public.ptg_studio_issue_limits(user_id uuid primary key references public.user_profiles(id),window_started_at timestamptz not null,attempts int not null);
do $$declare t text;begin
 foreach t in array array['branches','user_profiles','app_sessions','ptg_studio_access_tickets','ptg_studio_proof_sessions','ptg_studio_cloud_backups','ptg_studio_issue_limits'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $$;
CREATE OR REPLACE FUNCTION public.ptg_studio_cloud_write(p_studio_id text, p_user_id uuid, p_record_key text, p_iv text, p_encrypted text, p_expected_version integer)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare new_version integer;
begin
 if p_expected_version = 0 then
   -- Hold a per-user/per-Studio transaction lock while enforcing the maximum.
   -- Without this, concurrent devices could bypass a simple COUNT check.
   perform pg_advisory_xact_lock(hashtextextended(p_user_id::text||':'||p_studio_id,0));
   if (select count(*) from public.ptg_studio_cloud_backups
       where owner_ptg_id=p_user_id and studio_id=p_studio_id) >= 30 then
     return null;
   end if;
   insert into public.ptg_studio_cloud_backups
      (studio_id,owner_ptg_id,record_key,iv,encrypted)
   values (p_studio_id,p_user_id,p_record_key,p_iv,p_encrypted)
   on conflict do nothing
   returning version into new_version;
 elsif p_expected_version between 1 and 1999999999 then
   update public.ptg_studio_cloud_backups
      set iv=p_iv,encrypted=p_encrypted,version=version+1,updated_at=clock_timestamp()
    where studio_id=p_studio_id and owner_ptg_id=p_user_id
      and record_key=p_record_key and version=p_expected_version
   returning version into new_version;
 end if;
 return new_version; -- null signals conflicting edit/version.
end
$function$;
CREATE OR REPLACE FUNCTION public.ptg_studio_reserve_issue_slot(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 reserved_count integer;
begin
 insert into public.ptg_studio_issue_limits as lim (user_id, window_started_at, attempts)
 values(p_user_id, clock_timestamp(), 1)
 on conflict(user_id) do update
 set window_started_at=case
   when lim.window_started_at <= clock_timestamp()-interval '60 seconds'
   then clock_timestamp() else lim.window_started_at end,
     attempts=case
   when lim.window_started_at <= clock_timestamp()-interval '60 seconds'
   then 1 else lim.attempts+1 end
 where lim.window_started_at <= clock_timestamp()-interval '60 seconds'
    or lim.attempts < 12
 returning attempts into reserved_count;
 return reserved_count is not null;
end
$function$;
revoke all on function public.ptg_studio_cloud_write(text,uuid,text,text,text,integer),public.ptg_studio_reserve_issue_slot(uuid) from public,anon,authenticated;
grant execute on function public.ptg_studio_cloud_write(text,uuid,text,text,text,integer),public.ptg_studio_reserve_issue_slot(uuid) to service_role;
commit;
notify pgrst,'reload schema';

-- Login and MegaPost integration fixture: relevant deployed schema fields only.
begin;
alter table public.branches add column branch_name text not null default 'Synthetic QA branch';
alter table public.user_profiles add column branch_id uuid references public.branches(id),add column failed_login_attempts integer not null default 0,add column locked_until timestamptz,add column updated_at timestamptz default now();
alter table public.app_sessions add column device_label text not null default '',add column revoke_reason text;
create table public.security_audit_logs(id bigint generated by default as identity primary key,actor_user_id uuid,branch_id uuid,event_category text,action text,target_identifier text,outcome text,message text,metadata jsonb,created_at timestamptz default now());
create schema private;
create table private.login_identities(auth_user_id uuid primary key references auth.users(id) on delete cascade,username text not null,normalized_username text not null unique,account_scope text not null,branch_id uuid,auth_email text not null,created_at timestamptz default now());
create schema megapost;
create table megapost.projects(id uuid primary key default gen_random_uuid(),branch_code text not null,owner_id uuid not null references auth.users(id),title text not null,revision integer not null default 1,document jsonb not null,created_at timestamptz default now(),updated_at timestamptz default now());
create schema promotion_registry;
create table promotion_registry.release_switches(name text primary key,enabled boolean not null);
insert into promotion_registry.release_switches values('megapost',true);
alter table private.login_identities enable row level security;
alter table megapost.projects enable row level security;
alter table promotion_registry.release_switches enable row level security;
alter table public.security_audit_logs enable row level security;
revoke all on schema private,megapost,promotion_registry from public,anon,authenticated;
grant usage on schema private,megapost,promotion_registry to service_role;
revoke all on private.login_identities,megapost.projects,promotion_registry.release_switches,public.security_audit_logs from public,anon,authenticated;
grant select,insert,update,delete on private.login_identities,megapost.projects,promotion_registry.release_switches,public.security_audit_logs to service_role;
grant usage,select on sequence public.security_audit_logs_id_seq to service_role;
-- Fixture-only provisioning RPC. The real login controller still resolves the
-- identity, checks the password with Auth and creates the application session.
create function public.qa_seed_login(p_actor uuid,p_branch uuid,p_username text,p_email text) returns void language sql set search_path='' as $$
 insert into private.login_identities(auth_user_id,username,normalized_username,account_scope,branch_id,auth_email)
 values(p_actor,p_username,upper(p_username),'BRANCH',p_branch,p_email)
$$;
revoke all on function public.qa_seed_login(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.qa_seed_login(uuid,uuid,text,text) to service_role;
CREATE OR REPLACE FUNCTION public.resolve_ptg_login_identity(p_username text, p_branch_code text DEFAULT NULL::text)
 RETURNS TABLE(auth_user_id uuid, auth_email text, account_scope text, username text, role_key text, display_name text, is_active boolean, failed_login_attempts integer, locked_until timestamp with time zone, session_version bigint, branch_id uuid, branch_code text, branch_name text, branch_status text, operational_status text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with normalized as (
    select upper(trim(p_username)) as username,
           nullif(upper(trim(p_branch_code)), '') as branch_code
  ),
  system_identity as (
    select li.auth_user_id, li.auth_email, li.account_scope, li.username,
           up.role_key, up.display_name, up.is_active,
           up.failed_login_attempts, up.locked_until, up.session_version,
           up.branch_id, b.branch_code, b.branch_name, b.status, b.operational_status
      from private.login_identities li
      join public.user_profiles up on up.id = li.auth_user_id
      left join public.branches b on b.id = up.branch_id
      cross join normalized n
     where li.account_scope = 'SYSTEM'
       and li.normalized_username = n.username
       and n.branch_code is null
  ),
  branch_identities as (
    select li.auth_user_id, li.auth_email, li.account_scope, li.username,
           up.role_key, up.display_name, up.is_active,
           up.failed_login_attempts, up.locked_until, up.session_version,
           up.branch_id, b.branch_code, b.branch_name, b.status, b.operational_status
      from private.login_identities li
      join public.user_profiles up on up.id = li.auth_user_id
      join public.branches b on b.id = up.branch_id
      cross join normalized n
     where li.account_scope = 'BRANCH'
       and li.normalized_username = n.username
       and (n.branch_code is null or b.branch_code = n.branch_code)
       and (n.branch_code is not null or up.is_active = true)
       and not exists (select 1 from system_identity)
  )
  select * from system_identity
  union all
  select * from branch_identities
$function$;
CREATE OR REPLACE FUNCTION public.get_ptg_login_username(p_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select li.username
  from private.login_identities li
  where li.auth_user_id = p_user_id
  limit 1
$function$;
CREATE OR REPLACE FUNCTION public.record_ptg_login_failure(p_user_id uuid)
 RETURNS TABLE(failed_login_attempts integer, locked_until timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_attempts integer;
  v_locked_until timestamptz;
begin
  update public.user_profiles as p
     set failed_login_attempts = case
           when locked_until is not null and locked_until <= now() then 1
           else failed_login_attempts + 1
         end,
         locked_until = case
           when (case
             when locked_until is not null and locked_until <= now() then 1
             else failed_login_attempts + 1
           end) >= 5 then now() + interval '15 minutes'
           when locked_until is not null and locked_until > now() then locked_until
           else null
         end,
         updated_at = now()
   where p.id = p_user_id
   returning p.failed_login_attempts, p.locked_until
        into v_attempts, v_locked_until;

  return query select v_attempts, v_locked_until;
end;
$function$;
CREATE OR REPLACE FUNCTION public.clear_ptg_login_failures(p_user_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.user_profiles as p
     set failed_login_attempts = 0,
         locked_until = null,
         updated_at = now()
   where p.id = p_user_id
$function$;
CREATE OR REPLACE FUNCTION public.promotion_registry_release_enabled(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select coalesce((select enabled from promotion_registry.release_switches where name=p_name),false)
$function$;
CREATE OR REPLACE FUNCTION megapost.member(p_actor uuid, p_branch text)
 RETURNS user_profiles
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare a public.user_profiles%rowtype;
begin
 select p.* into a from public.user_profiles p where p.id=p_actor and p.is_active and not p.must_change_password
 and (p.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN') or (p.role_key='BRANCH_USER' and upper(btrim(p.legacy_role))='TEAM LEADER'));
 if not found or not exists(select 1 from public.branches b where b.branch_code=p_branch and b.status='ACTIVE' and b.operational_status='ON'
  and (a.role_key='SYSTEM_ADMIN' or b.id=a.branch_id)) then raise exception using errcode='42501',message='Active authorized Studio branch required';end if;
 return a;
end;$function$;
CREATE OR REPLACE FUNCTION public.megapost_project_action(p_actor uuid, p_branch text, p_action text, p_id uuid DEFAULT NULL::uuid, p_title text DEFAULT NULL::text, p_revision integer DEFAULT NULL::integer, p_document jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare a public.user_profiles%rowtype; p megapost.projects%rowtype; result jsonb;
begin
 a:=megapost.member(p_actor,p_branch);
 if p_action='list' then
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title,'revision',revision,'updated_at',updated_at,'can_edit',owner_id=p_actor or a.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN')) order by updated_at desc),'[]'::jsonb) into result from megapost.projects where branch_code=p_branch;
  return result;
 elsif p_action='get' then
  select * into p from megapost.projects where id=p_id and branch_code=p_branch;
  if not found then raise exception using errcode='22023',message='Project unavailable for this branch';end if;
  return jsonb_build_object('id',p.id,'title',p.title,'revision',p.revision,'document',p.document,'can_edit',p.owner_id=p_actor or a.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN'));
 elsif p_action='save' then
  if length(btrim(coalesce(p_title,''))) not between 1 and 100 or jsonb_typeof(p_document) is distinct from 'object' or p_document->>'branch' is distinct from p_branch
    or p_document->>'version' is distinct from '1' or octet_length(p_document::text)>5242880
    or p_document ?| array['access_token','refresh_token','password','session','offer'] then raise exception using errcode='22023',message='Invalid project or project exceeds 5 MB';end if;
  perform pg_advisory_xact_lock(hashtextextended('megapost-projects|'||p_branch,0));
  if p_id is not null then
   select * into p from megapost.projects where id=p_id and branch_code=p_branch for update;
   if not found or (p.owner_id<>p_actor and a.role_key not in ('SYSTEM_ADMIN','BRANCH_ADMIN')) then raise exception using errcode='42501',message='Project unavailable or read-only';end if;
   if p.revision is distinct from p_revision then raise exception using errcode='22023',message='Project changed. Retrieve latest or duplicate as new';end if;
  elsif (select count(*) from megapost.projects where branch_code=p_branch)>=50 then raise exception using errcode='22023',message='Branch project limit reached';end if;
  if coalesce((select sum(octet_length(document::text)) from megapost.projects where branch_code=p_branch and id is distinct from p_id),0)+octet_length(p_document::text)>31457280 then raise exception using errcode='22023',message='Branch project storage limit reached. Use local backups or remove older projects';end if;
  if p_id is null then insert into megapost.projects(branch_code,owner_id,title,document) values(p_branch,p_actor,btrim(p_title),p_document) returning * into p;
  else update megapost.projects set title=btrim(p_title),document=p_document,revision=revision+1,updated_at=now() where id=p_id returning * into p;end if;
  return jsonb_build_object('id',p.id,'title',p.title,'revision',p.revision,'updated_at',p.updated_at,'can_edit',true);
 elsif p_action='delete' then
  select * into p from megapost.projects where id=p_id and branch_code=p_branch for update;
  if not found or (p.owner_id<>p_actor and a.role_key not in ('SYSTEM_ADMIN','BRANCH_ADMIN')) then raise exception using errcode='42501',message='Project unavailable or read-only';end if;
  if p.revision is distinct from p_revision then raise exception using errcode='22023',message='Project changed; reload first';end if;
  delete from megapost.projects where id=p_id;return jsonb_build_object('deleted',true);
 end if;
 raise exception using errcode='22023',message='Unknown project action';
end;$function$;
revoke all on function public.resolve_ptg_login_identity(text,text),public.get_ptg_login_username(uuid),public.record_ptg_login_failure(uuid),public.clear_ptg_login_failures(uuid),public.promotion_registry_release_enabled(text),megapost.member(uuid,text),public.megapost_project_action(uuid,text,text,uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.resolve_ptg_login_identity(text,text),public.get_ptg_login_username(uuid),public.record_ptg_login_failure(uuid),public.clear_ptg_login_failures(uuid),public.promotion_registry_release_enabled(text),megapost.member(uuid,text),public.megapost_project_action(uuid,text,text,uuid,text,integer,jsonb) to service_role;
commit;
notify pgrst,'reload schema';

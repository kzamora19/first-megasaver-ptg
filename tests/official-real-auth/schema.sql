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

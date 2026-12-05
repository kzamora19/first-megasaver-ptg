-- Candidate installation unit only; never run against production during validation.
-- Branch-level display price-tag replacement tracking. History is append-only;
-- open follow-ups stay visible until staff confirm the physical replacement.
begin;
create schema if not exists ptg_display_private;
revoke all on schema ptg_display_private from public,anon,authenticated;
grant usage on schema ptg_display_private to service_role;

create table if not exists ptg_display_private.tags(
 branch_id uuid not null references public.branches(id) on delete restrict,
 barcode text not null check(length(barcode) between 1 and 100),
 campaign text not null check(length(campaign) between 1 and 160),
 variant text not null check(length(variant) between 1 and 80),
 price numeric(12,2) not null check(price>0),
 installed_on date not null,
 confirmed_by uuid not null, confirmed_at timestamptz not null,
 primary key(branch_id,barcode,campaign,variant)
);
create table if not exists ptg_display_private.events(
 id bigint generated always as identity primary key,
 branch_id uuid not null references public.branches(id) on delete restrict,
 barcode text not null, campaign text not null, variant text not null,
 kind text not null check(kind in ('FLAGGED','REPLACED','SUPERSEDED')),
 price numeric(12,2) not null check(price>0),
 offer_id text, installed_on date,
 actor_id uuid not null, request_id uuid unique,
 created_at timestamptz not null default now()
);
create index if not exists display_tag_events_branch_idx on ptg_display_private.events(branch_id,created_at desc);
create table if not exists ptg_display_private.follow_ups(
 id uuid primary key default gen_random_uuid(),
 branch_id uuid not null references public.branches(id) on delete restrict,
 barcode text not null, campaign text not null, variant text not null,
 target_price numeric(12,2) not null check(target_price>0), offer_id text,
 flagged_by uuid not null, flagged_at timestamptz not null default now(),
 closed_at timestamptz, closed_by uuid, closed_reason text check(closed_reason in ('CONFIRMED','SUPERSEDED')),
 check((closed_at is null)=(closed_reason is null))
);
create unique index if not exists display_tag_open_follow_up_uq on ptg_display_private.follow_ups(branch_id,barcode,campaign,variant) where closed_at is null;

alter table ptg_display_private.tags enable row level security;
alter table ptg_display_private.events enable row level security;
alter table ptg_display_private.follow_ups enable row level security;
revoke all on all tables in schema ptg_display_private from public,anon,authenticated;
grant select,insert,update on ptg_display_private.tags,ptg_display_private.follow_ups to service_role;
grant select,insert on ptg_display_private.events to service_role;

create or replace function ptg_display_private.reject_event_change() returns trigger language plpgsql set search_path='' as $fn$
begin raise exception using errcode='42501',message='Display tag history is append-only'; end $fn$;
drop trigger if exists display_tag_events_append_only on ptg_display_private.events;
create trigger display_tag_events_append_only before update or delete on ptg_display_private.events
 for each row execute function ptg_display_private.reject_event_change();

create or replace function ptg_display_private.norm(p text) returns text language sql immutable set search_path='' as
$fn$ select upper(regexp_replace(btrim(coalesce(p,'')),'\s+',' ','g')) $fn$;

-- Re-check the PTG app session and branch scope in the same transaction as the write.
-- p_need: VIEW (any role in scope), CONFIRM (branch staff or System Admin), FLAG (Branch/System Admin).
create or replace function ptg_display_private.authorize(p_actor uuid,p_session uuid,p_branch_code text,p_need text)
returns uuid language plpgsql stable set search_path='' as $fn$
declare b uuid; r text; home uuid;
begin
 select u.role_key,u.branch_id into r,home from public.user_profiles u join public.app_sessions s on s.user_id=u.id
  where u.id=p_actor and s.id=p_session and u.is_active and not u.must_change_password
  and s.session_version=u.session_version and s.revoked_at is null and s.expires_at>now()
  and s.last_activity_at>=now()-case when s.remember_device then interval '7 days' else interval '30 minutes' end;
 if r is null then raise exception using errcode='42501',message='Active PTG session required'; end if;
 select id into b from public.branches where branch_code=ptg_display_private.norm(p_branch_code) and status='ACTIVE';
 if b is null then raise exception using errcode='22023',message='Unknown or inactive branch'; end if;
 if r in ('BRANCH_ADMIN','BRANCH_USER') and home is distinct from b then
  raise exception using errcode='42501',message='Branch outside your scope'; end if;
 if p_need='CONFIRM' and r='SYSTEM_VIEWER' then raise exception using errcode='42501',message='Viewers cannot confirm replacements'; end if;
 if p_need='FLAG' and r not in ('SYSTEM_ADMIN','BRANCH_ADMIN') then raise exception using errcode='42501',message='Branch Admin or System Admin required'; end if;
 return b;
end $fn$;

create or replace function public.ptg_display_tag_flag(p_actor uuid,p_session uuid,p_branch_code text,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare b uuid; item record; open_row ptg_display_private.follow_ups%rowtype; current_price numeric; opened int:=0; unchanged int:=0; superseded int:=0; already int:=0;
begin
 b:=ptg_display_private.authorize(p_actor,p_session,p_branch_code,'FLAG');
 if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 500 then
  raise exception using errcode='22023',message='Flag 1–500 display tags'; end if;
 if exists(select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e->'barcode')<>'string' or jsonb_typeof(e->'new_price')<>'number') then
  raise exception using errcode='22023',message='Each tag needs a text barcode and numeric new price'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ptg-display:'||b::text,0));
 for item in select btrim(x.barcode) barcode,coalesce(nullif(ptg_display_private.norm(x.campaign),''),'REGULAR') campaign,
   coalesce(nullif(ptg_display_private.norm(x.variant),''),'STANDARD') variant,round(x.new_price,2) price,nullif(btrim(coalesce(x.offer_id,'')),'') offer_id
   from jsonb_to_recordset(p_items) x(barcode text,campaign text,variant text,new_price numeric,offer_id text) loop
  if length(item.barcode) not between 1 and 100 or item.price is null or item.price<=0 or item.price>=10000000000 or length(item.campaign)>160 or length(item.variant)>80 or length(coalesce(item.offer_id,''))>120 then
   raise exception using errcode='22023',message='Invalid display tag'; end if;
  select price into current_price from ptg_display_private.tags where branch_id=b and barcode=item.barcode and campaign=item.campaign and variant=item.variant;
  select * into open_row from ptg_display_private.follow_ups where branch_id=b and barcode=item.barcode and campaign=item.campaign and variant=item.variant and closed_at is null;
  if found and open_row.target_price=item.price then unchanged:=unchanged+1; continue; end if;
  if not found and current_price=item.price then already:=already+1; continue; end if;
  if found then
   update ptg_display_private.follow_ups set closed_at=now(),closed_by=p_actor,closed_reason='SUPERSEDED' where id=open_row.id;
   insert into ptg_display_private.events(branch_id,barcode,campaign,variant,kind,price,offer_id,actor_id) values(b,item.barcode,item.campaign,item.variant,'SUPERSEDED',open_row.target_price,open_row.offer_id,p_actor);
   superseded:=superseded+1;
  end if;
  insert into ptg_display_private.follow_ups(branch_id,barcode,campaign,variant,target_price,offer_id,flagged_by) values(b,item.barcode,item.campaign,item.variant,item.price,item.offer_id,p_actor);
  insert into ptg_display_private.events(branch_id,barcode,campaign,variant,kind,price,offer_id,actor_id) values(b,item.barcode,item.campaign,item.variant,'FLAGGED',item.price,item.offer_id,p_actor);
  opened:=opened+1;
 end loop;
 insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
 values(p_actor,b,'DISPLAY_TAG','FLAG',ptg_display_private.norm(p_branch_code),'SUCCESS','Display tags flagged for replacement.',jsonb_build_object('opened',opened,'unchanged',unchanged,'superseded',superseded,'already_current',already));
 return jsonb_build_object('opened',opened,'unchanged',unchanged,'superseded',superseded,'alreadyCurrent',already);
end $fn$;

create or replace function public.ptg_display_tag_confirm(p_actor uuid,p_session uuid,p_request uuid,p_branch_code text,p_barcode text,p_campaign text,p_variant text,p_price numeric,p_installed_on date)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare b uuid; c text; v text; bc text; prior ptg_display_private.events%rowtype; ev bigint; open_row ptg_display_private.follow_ups%rowtype; today date:=(now() at time zone 'Asia/Manila')::date;
begin
 b:=ptg_display_private.authorize(p_actor,p_session,p_branch_code,'CONFIRM');
 bc:=btrim(coalesce(p_barcode,'')); c:=coalesce(nullif(ptg_display_private.norm(p_campaign),''),'REGULAR'); v:=coalesce(nullif(ptg_display_private.norm(p_variant),''),'STANDARD');
 if p_request is null or length(bc) not between 1 and 100 or length(c)>160 or length(v)>80 or p_price is null or p_price<=0 or p_price>=10000000000
  or p_installed_on is null or p_installed_on>today or p_installed_on<today-60 then
  raise exception using errcode='22023',message='Provide the barcode, displayed price and a replacement date within the last 60 days'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ptg-display:'||b::text,0));
 select * into prior from ptg_display_private.events where request_id=p_request;
 if found then
  if prior.actor_id<>p_actor or prior.branch_id<>b or prior.barcode<>bc or prior.campaign<>c or prior.variant<>v or prior.price<>round(p_price,2) or prior.installed_on<>p_installed_on then
   raise exception using errcode='22023',message='Request ID was already used for a different confirmation'; end if;
  return jsonb_build_object('eventId',prior.id,'recovered',true,'stillOpen',exists(select 1 from ptg_display_private.follow_ups where branch_id=b and barcode=bc and campaign=c and variant=v and closed_at is null));
 end if;
 insert into ptg_display_private.events(branch_id,barcode,campaign,variant,kind,price,installed_on,actor_id,request_id)
  values(b,bc,c,v,'REPLACED',round(p_price,2),p_installed_on,p_actor,p_request) returning id into ev;
 insert into ptg_display_private.tags(branch_id,barcode,campaign,variant,price,installed_on,confirmed_by,confirmed_at)
  values(b,bc,c,v,round(p_price,2),p_installed_on,p_actor,now())
  on conflict(branch_id,barcode,campaign,variant) do update set price=excluded.price,installed_on=excluded.installed_on,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at
  where ptg_display_private.tags.installed_on<=excluded.installed_on;
 select * into open_row from ptg_display_private.follow_ups where branch_id=b and barcode=bc and campaign=c and variant=v and closed_at is null;
 -- Only a replacement at the flagged price closes the follow-up; anything else stays visible.
 if found and open_row.target_price=round(p_price,2) then
  update ptg_display_private.follow_ups set closed_at=now(),closed_by=p_actor,closed_reason='CONFIRMED' where id=open_row.id;
 end if;
 insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
 values(p_actor,b,'DISPLAY_TAG','CONFIRM_REPLACEMENT',bc,'SUCCESS','Physical display tag replacement confirmed.',jsonb_build_object('event_id',ev,'campaign',c,'variant',v));
 return jsonb_build_object('eventId',ev,'recovered',false,'stillOpen',exists(select 1 from ptg_display_private.follow_ups where branch_id=b and barcode=bc and campaign=c and variant=v and closed_at is null));
end $fn$;

create or replace function public.ptg_display_tag_board(p_actor uuid,p_session uuid,p_branch_code text)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare b uuid; today date:=(now() at time zone 'Asia/Manila')::date;
begin
 b:=ptg_display_private.authorize(p_actor,p_session,p_branch_code,'VIEW');
 return jsonb_build_object(
  'tags',coalesce((select jsonb_agg(jsonb_build_object('barcode',barcode,'campaign',campaign,'variant',variant,'price',price,'installedOn',installed_on) order by barcode,campaign,variant)
    from ptg_display_private.tags where branch_id=b),'[]'),
  'open',coalesce((select jsonb_agg(jsonb_build_object('id',id,'barcode',barcode,'campaign',campaign,'variant',variant,'targetPrice',target_price,'offerId',offer_id,
    'flaggedAt',flagged_at,'daysOpen',today-(flagged_at at time zone 'Asia/Manila')::date) order by flagged_at,barcode)
    from ptg_display_private.follow_ups where branch_id=b and closed_at is null),'[]'),
  'history',coalesce((select jsonb_agg(h order by (h->>'id')::bigint desc) from (select jsonb_build_object('id',id,'barcode',barcode,'campaign',campaign,'variant',variant,'kind',kind,'price',price,'installedOn',installed_on,'at',created_at) h
    from ptg_display_private.events where branch_id=b order by id desc limit 200) recent),'[]'));
end $fn$;

revoke all on function ptg_display_private.authorize(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.ptg_display_tag_flag(uuid,uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.ptg_display_tag_confirm(uuid,uuid,uuid,text,text,text,text,numeric,date) from public,anon,authenticated;
revoke all on function public.ptg_display_tag_board(uuid,uuid,text) from public,anon,authenticated;
grant execute on function ptg_display_private.authorize(uuid,uuid,text,text),ptg_display_private.norm(text) to service_role;
grant execute on function public.ptg_display_tag_flag(uuid,uuid,text,jsonb),public.ptg_display_tag_confirm(uuid,uuid,uuid,text,text,text,text,numeric,date),public.ptg_display_tag_board(uuid,uuid,text) to service_role;
commit;

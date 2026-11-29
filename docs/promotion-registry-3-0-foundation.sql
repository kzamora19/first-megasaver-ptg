-- Promotion PDF 3.0 foundation. Apply to PTG authority or isolated integration staging only.
-- Additive; never update legacy memo products or Sales Tracker records.
create schema promotion_registry;
revoke all on schema promotion_registry from public, anon, authenticated;
grant usage on schema promotion_registry to service_role;

create table promotion_registry.memos (
 id uuid primary key default gen_random_uuid(),
 file_digest text not null unique check(file_digest ~ '^[0-9a-f]{64}$'),
 source_file text not null check(length(btrim(source_file)) between 1 and 255),
 memo_number text not null default '' check(length(memo_number)<=120),
 campaign text not null default '' check(length(campaign)<=80 and campaign<>'SUBDEALER'),
 applicability text not null default 'all' check(applicability in ('all','selected','specific')),
 -- Canonical PTG branch codes, not foreign project UUIDs.
 branch_codes text[] not null default '{}',
 created_by uuid not null,
 created_at timestamptz not null default now(),
 check((applicability='all' and cardinality(branch_codes)=0) or
       (applicability='selected' and cardinality(branch_codes)>=1) or
       (applicability='specific' and cardinality(branch_codes)=1)),
 check(array_position(branch_codes,null) is null)
);
create table promotion_registry.offers (
 id uuid primary key default gen_random_uuid(),
 memo_id uuid not null references promotion_registry.memos(id) on delete restrict,
 source_key text not null check(source_key ~ '^[0-9a-f]{64}$'),
 barcode text not null check(length(btrim(barcode)) between 1 and 80),
 description text not null check(length(btrim(description)) between 1 and 500),
 brand text not null default '',
 category text not null default '',
 valid_from date not null check(isfinite(valid_from)),
 valid_to date not null check(isfinite(valid_to)),
 source_page integer not null check(source_page>=1),
 source_excerpt text not null check(length(btrim(source_excerpt)) between 1 and 4000),
 memo_srp numeric check(memo_srp between 0 and 9999999999.99 and memo_srp=round(memo_srp,2)),
 cash_price numeric check(cash_price between 0 and 9999999999.99 and cash_price=round(cash_price,2)),
 tag_price numeric check(tag_price between 0.01 and 9999999999.99 and tag_price=round(tag_price,2)),
 installments jsonb not null default '[]' check(jsonb_typeof(installments)='array'),
 restrictions text not null default '',
 created_by uuid not null,
 created_at timestamptz not null default now(),
 revoked_at timestamptz,
 revoked_by uuid,
 check(valid_to>=valid_from),
 check((revoked_at is null)=(revoked_by is null)),
 unique(memo_id,source_key)
);
create index registry_offer_lookup on promotion_registry.offers(barcode,valid_from,valid_to) where revoked_at is null;
create table promotion_registry.audit (
 id bigint generated always as identity primary key,
 memo_id uuid not null references promotion_registry.memos(id) on delete restrict,
 actor uuid not null,
 action text not null check(action in ('import','retry','revert','metadata','override')),
 details jsonb not null default '{}',
 created_at timestamptz not null default now()
);
-- Private schema plus RLS. Only a trusted server may use these objects.
alter table promotion_registry.memos enable row level security;
alter table promotion_registry.offers enable row level security;
alter table promotion_registry.audit enable row level security;
revoke all on all tables in schema promotion_registry from public,anon,authenticated;
grant select,insert,update on promotion_registry.memos,promotion_registry.offers to service_role;
grant select,insert on promotion_registry.audit to service_role;
grant usage,select on all sequences in schema promotion_registry to service_role;

-- Never infer branch membership from an arbitrary client-supplied ID.
-- Call only from an authenticated server that maps the session to an authorized branch code.
create function promotion_registry.applicable(p_scope text,p_codes text[],p_branch text)
returns boolean language sql immutable security invoker set search_path='' as $$
 select nullif(btrim(p_branch),'') is not null and
        (p_scope='all' or (p_scope in ('selected','specific') and p_branch=any(p_codes)));
$$;
revoke all on function promotion_registry.applicable(text,text[],text) from public,anon,authenticated;
grant execute on function promotion_registry.applicable(text,text[],text) to service_role;

-- Shared read projection: preserve all competing active offers, never choose one silently.
create function public.promotion_registry_active_candidates(p_branch text,p_barcode text)
returns table(offer_id uuid,memo_id uuid,barcode text,valid_from date,valid_to date,tag_price numeric,cash_price numeric,source_page integer,source_file text,source_excerpt text,campaign text,restrictions text,installments jsonb,memo_srp numeric,description text,price_conflict boolean)
language sql stable security invoker set search_path='' as $$
 with active as (
 select o.*,m.source_file,m.campaign
 from promotion_registry.offers o join promotion_registry.memos m on m.id=o.memo_id
 where o.revoked_at is null and o.barcode=p_barcode
   and (now() at time zone 'Asia/Manila')::date between o.valid_from and o.valid_to
   and promotion_registry.applicable(m.applicability,m.branch_codes,p_branch)
   and exists(select 1 from public.branches b where b.branch_code=p_branch)
 ), conflicts as (
 select count(distinct jsonb_build_array(a.tag_price,a.cash_price,a.memo_srp,a.installments,a.restrictions))>1 as conflicting from active a
 )
 select a.id,a.memo_id,a.barcode,a.valid_from,a.valid_to,a.tag_price,a.cash_price,a.source_page,a.source_file,a.source_excerpt,a.campaign,a.restrictions,a.installments,a.memo_srp,a.description,c.conflicting
 from active a cross join conflicts c;
$$;
revoke all on function public.promotion_registry_active_candidates(text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_active_candidates(text,text) to service_role;

-- Service-only transactional memo write; the Edge caller must resolve the actor
-- from the verified PTG session, not accept it from the browser.
create function public.promotion_registry_import_memo(p_actor uuid,p_digest text,p_file text,p_number text,p_campaign text,p_scope text,p_codes text[],p_offers jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_memo promotion_registry.memos%rowtype;
 v_existing promotion_registry.offers%rowtype;
 v_row promotion_registry.offers%rowtype;
 v_item jsonb;
 v_term jsonb;
 v_added int:=0; v_skipped int:=0;
 v_codes text[]; v_name text;
begin
 if not exists(select 1 from public.user_profiles where id=p_actor and role_key='SYSTEM_ADMIN' and is_active and not must_change_password) then
   raise exception using errcode='42501',message='Active System Admin required';
 end if;
 if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or p_offers is null or jsonb_typeof(p_offers)<>'array' then
   raise exception using errcode='22023',message='Invalid PDF or offers';
 end if;
 if jsonb_array_length(p_offers) not between 1 and 3000 then
   raise exception using errcode='22023',message='Provide 1–3000 reviewed offers per memo';
 end if;
 if p_scope is null or p_scope not in ('all','selected','specific') or p_codes is null or
    exists(select 1 from unnest(p_codes) c where c is null or not exists(select 1 from public.branches b where b.branch_code=c)) then
   raise exception using errcode='22023',message='Unknown promotion applicability or branch';
 end if;
 select coalesce(array_agg(distinct c order by c),'{}') into v_codes from unnest(p_codes) c;
 v_name:=upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g')));
 perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||p_digest,0));
 insert into promotion_registry.memos(file_digest,source_file,memo_number,campaign,applicability,branch_codes,created_by)
 values(p_digest,p_file,coalesce(p_number,''),v_name,p_scope,v_codes,p_actor)
 on conflict(file_digest) do nothing;
 select * into strict v_memo from promotion_registry.memos where file_digest=p_digest;
 if (v_memo.memo_number,v_memo.campaign,v_memo.applicability,v_memo.branch_codes)
   is distinct from (coalesce(p_number,''),v_name,p_scope,v_codes) then
   raise exception using errcode='22023',message='Existing memo metadata differs; review before retry';
 end if;
 for v_item in select value from jsonb_array_elements(p_offers) loop
   if jsonb_typeof(v_item)<>'object' then raise exception using errcode='22023',message='Invalid offer'; end if;
   v_row:=jsonb_populate_record(null::promotion_registry.offers,v_item);
   v_row.memo_id:=v_memo.id;
   v_row.created_by:=p_actor;
   v_row.brand:=coalesce(v_row.brand,'');
   v_row.category:=coalesce(v_row.category,'');
   v_row.restrictions:=coalesce(v_row.restrictions,'');
   v_row.installments:=coalesce(v_row.installments,'[]');
   if v_row.tag_price is null and v_row.cash_price is null and jsonb_array_length(v_row.installments)=0 then
     raise exception using errcode='22023',message='No source promotional price';
   end if;
   if jsonb_typeof(v_row.installments)<>'array' then raise exception using errcode='22023',message='Invalid installments'; end if;
   for v_term in select value from jsonb_array_elements(v_row.installments) loop
     if jsonb_typeof(v_term)<>'object' or not coalesce((v_term->>'months')::integer between 1 and 120,false)
       or not coalesce(v_term->>'basis' in ('monthly','total'),false)
       or not coalesce((v_term->>'amount')::numeric between 0.01 and 9999999999.99 and
       (v_term->>'amount')::numeric=round((v_term->>'amount')::numeric,2),false) then
       raise exception using errcode='22023',message='Invalid printed installment term';
     end if;
   end loop;
   select * into v_existing from promotion_registry.offers where memo_id=v_memo.id and source_key=v_row.source_key;
   if found then
     if v_existing.revoked_at is not null or
       (v_existing.barcode,v_existing.description,v_existing.brand,v_existing.category,v_existing.valid_from,v_existing.valid_to,v_existing.source_page,v_existing.source_excerpt,v_existing.memo_srp,v_existing.cash_price,v_existing.tag_price,v_existing.installments,v_existing.restrictions)
       is distinct from
       (v_row.barcode,v_row.description,v_row.brand,v_row.category,v_row.valid_from,v_row.valid_to,v_row.source_page,v_row.source_excerpt,v_row.memo_srp,v_row.cash_price,v_row.tag_price,v_row.installments,v_row.restrictions) then
       raise exception using errcode='22023',message='Conflicting or revoked offer identity; review required';
     end if;
     v_skipped:=v_skipped+1;
   else
     insert into promotion_registry.offers(memo_id,source_key,barcode,description,brand,category,valid_from,valid_to,source_page,source_excerpt,memo_srp,cash_price,tag_price,installments,restrictions,created_by)
       values(v_memo.id,v_row.source_key,v_row.barcode,v_row.description,v_row.brand,v_row.category,v_row.valid_from,v_row.valid_to,v_row.source_page,v_row.source_excerpt,v_row.memo_srp,v_row.cash_price,v_row.tag_price,v_row.installments,v_row.restrictions,p_actor);
     v_added:=v_added+1;
   end if;
 end loop;
 insert into promotion_registry.audit(memo_id,actor,action,details)
 values(v_memo.id,p_actor,case when v_added=0 then 'retry' else 'import' end,jsonb_build_object('added',v_added,'skipped',v_skipped));
 return jsonb_build_object('memo_id',v_memo.id,'added',v_added,'skipped',v_skipped);
end;$$;
revoke all on function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) from public,anon,authenticated;
grant execute on function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) to service_role;
notify pgrst,'reload schema';

-- Data Desk Promotion PDF Import 2.1 — Sales Tracker destination.
-- Run on the Sales Tracker project only. Do not run on PTG.
-- Metadata is separate from existing price/sales records; the original import RPC remains authoritative.
create table if not exists public.sales_promotion_pdf_metadata (
  promotion_id uuid primary key references public.reviewed_promotions(id) on delete cascade,
  file_digest text not null check(file_digest ~ '^[0-9a-f]{64}$'),
  memo_number text not null default '' check(length(memo_number)<=120),
  campaign text not null default '' check(length(campaign)<=80 and campaign<>'SUBDEALER'),
  linked_by uuid not null default auth.uid() references public.profiles(id),
  linked_at timestamptz not null default now(),
  updated_by uuid not null default auth.uid() references public.profiles(id),
  updated_at timestamptz not null default now()
);
create index if not exists sales_promotion_pdf_metadata_digest_idx on public.sales_promotion_pdf_metadata(file_digest);
create index if not exists sales_promotion_pdf_metadata_campaign_idx on public.sales_promotion_pdf_metadata(campaign);
alter table public.sales_promotion_pdf_metadata enable row level security;
revoke all on public.sales_promotion_pdf_metadata from public,anon,authenticated;
grant select on public.sales_promotion_pdf_metadata to authenticated;
grant insert(promotion_id,file_digest,memo_number,campaign) on public.sales_promotion_pdf_metadata to authenticated;
grant update(campaign) on public.sales_promotion_pdf_metadata to authenticated;
grant all on public.sales_promotion_pdf_metadata to service_role;
drop policy if exists pdf_metadata_read on public.sales_promotion_pdf_metadata;
create policy pdf_metadata_read on public.sales_promotion_pdf_metadata for select to authenticated
using (exists(select 1 from public.reviewed_promotions r where r.id=promotion_id));
drop policy if exists pdf_metadata_insert on public.sales_promotion_pdf_metadata;
create policy pdf_metadata_insert on public.sales_promotion_pdf_metadata for insert to authenticated
with check (linked_by=(select auth.uid()) and updated_by=(select auth.uid()) and
  exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.active and p.role='admin') and
  exists(select 1 from public.reviewed_promotions r where r.id=promotion_id and r.revoked_at is null and public.can_manage_branch(r.branch_id)));
drop policy if exists pdf_metadata_update on public.sales_promotion_pdf_metadata;
create policy pdf_metadata_update on public.sales_promotion_pdf_metadata for update to authenticated
using (exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.active and p.role='admin') and
  exists(select 1 from public.reviewed_promotions r where r.id=promotion_id and r.revoked_at is null and public.can_manage_branch(r.branch_id)))
with check (exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.active and p.role='admin') and
  exists(select 1 from public.reviewed_promotions r where r.id=promotion_id and r.revoked_at is null and public.can_manage_branch(r.branch_id)));
create or replace function public.sales_promotion_pdf_metadata_stamp()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  new.campaign:=upper(btrim(regexp_replace(coalesce(new.campaign,''),'[[:space:]]+',' ','g')));
  if tg_op='UPDATE' then
    new.updated_by:=auth.uid();
    new.updated_at:=now();
  end if;
  return new;
end;$$;
revoke all on function public.sales_promotion_pdf_metadata_stamp() from public,anon,authenticated;
drop trigger if exists pdf_metadata_stamp on public.sales_promotion_pdf_metadata;
create trigger pdf_metadata_stamp before insert or update on public.sales_promotion_pdf_metadata for each row execute function public.sales_promotion_pdf_metadata_stamp();

create or replace function public.import_named_source_priced_promotions(
  p_branch uuid,p_offers jsonb,p_campaign text,p_memo_number text,p_file_digest text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_name text:=upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g')));
  v_number text:=btrim(coalesce(p_memo_number,''));
  v_result jsonb;
  v_offer jsonb;
  v_payload jsonb:='[]'::jsonb;
  v_existing public.sales_promotion_pdf_metadata%rowtype;
  v_row public.reviewed_promotions%rowtype;
  v_matches integer;
  v_ids uuid[];
begin
  if auth.uid() is null or p_branch is null or not public.can_manage_branch(p_branch)
     or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role='admin') then
    raise exception using errcode='42501',message='A Sales Tracker administrator must import promotions for an authorized branch';
  end if;
  if p_file_digest is null or p_file_digest !~ '^[0-9a-f]{64}$' or length(v_name)>80 or v_name='SUBDEALER' or length(v_number)>120
     or p_offers is null or jsonb_typeof(p_offers)<>'array' then
    raise exception using errcode='22023',message='Invalid source PDF or promotion name';
  end if;
  if jsonb_array_length(p_offers) not between 1 and 1000 then
    raise exception using errcode='22023',message='Provide between 1 and 1000 promotion offers';
  end if;
  -- Serialize retries of this file/branch. Keep the first imported filename for identical PDF bytes.
  perform pg_advisory_xact_lock(hashtextextended('PDF_METADATA|'||p_branch::text||'|'||p_file_digest,0));
  for v_offer in select value from jsonb_array_elements(p_offers) loop
    select array_agg(r.id) into v_ids from public.reviewed_promotions r
      join public.sales_promotion_pdf_metadata m on m.promotion_id=r.id
      where r.branch_id=p_branch and r.revoked_at is null and m.file_digest=p_file_digest
        and r.barcode=public.normalize_barcode(v_offer->>'p_barcode')
        and r.source_page=(v_offer->>'p_source_page')::integer
        and r.source_excerpt=v_offer->>'p_source_excerpt'
        and r.valid_from is not distinct from (v_offer->>'p_valid_from')::date
        and r.valid_to is not distinct from (v_offer->>'p_valid_to')::date;
    if coalesce(cardinality(v_ids),0)>1 then raise exception using errcode='22023',message='Multiple saved rows match this PDF offer'; end if;
    if coalesce(cardinality(v_ids),0)=1 then
      select * into v_row from public.reviewed_promotions where id=v_ids[1];
      v_offer:=jsonb_set(v_offer,'{p_source_name}',to_jsonb(v_row.source_name));
    end if;
    v_payload:=v_payload||jsonb_build_array(v_offer);
  end loop;
  -- Price validation, authorization, duplicate handling and inserts remain in the existing RPC.
  v_result:=public.import_source_priced_promotions(p_branch,v_payload);
  for v_offer in select value from jsonb_array_elements(v_payload) loop
    select array_agg(r.id) into v_ids from public.reviewed_promotions r
    where r.branch_id=p_branch and r.revoked_at is null
      and r.barcode=public.normalize_barcode(v_offer->>'p_barcode')
      and r.source_name=v_offer->>'p_source_name' and r.source_page=(v_offer->>'p_source_page')::integer
      and (r.source_excerpt=v_offer->>'p_source_excerpt' or
        (r.source_excerpt not like 'barcode: %' and r.source_excerpt not like '% | barcode: %'
         and regexp_replace(r.source_excerpt,'[[:space:]]+','','g')=regexp_replace(
            regexp_replace(v_offer->>'p_source_excerpt','(^| [|] )(barcode|description|brand|category|model|memoSrp|tagPrice|cashPayment|remarks|months(6|9|12|18|24)): ','','g'),'[[:space:]]+','','g')))
      and r.valid_from is not distinct from (v_offer->>'p_valid_from')::date
      and r.valid_to is not distinct from (v_offer->>'p_valid_to')::date
      and r.description=btrim(v_offer->>'p_description') and r.components=v_offer->'p_components'
      and r.price_conflict is not distinct from (v_offer->>'p_price_conflict')::boolean
      and r.memo_srp is not distinct from (v_offer->>'p_memo_srp')::numeric
      and r.tag_price is not distinct from (v_offer->>'p_tag_price')::numeric;
    v_matches:=coalesce(cardinality(v_ids),0);
    if v_matches<>1 then raise exception using errcode='22023',message='Saved offer cannot be uniquely verified for campaign metadata; review the existing record'; end if;
    insert into public.sales_promotion_pdf_metadata(promotion_id,file_digest,memo_number,campaign)
      values(v_ids[1],p_file_digest,v_number,v_name) on conflict(promotion_id) do nothing;
    select * into v_existing from public.sales_promotion_pdf_metadata where promotion_id=v_ids[1];
    if not found or v_existing.file_digest<>p_file_digest or (v_number<>'' and v_existing.memo_number<>v_number)
       or (v_name<>'' and v_existing.campaign<>v_name) then
      raise exception using errcode='22023',message='This saved offer has different PDF/campaign metadata; correct the existing metadata before retrying';
    end if;
  end loop;
  return v_result;
end;$$;
revoke all on function public.import_named_source_priced_promotions(uuid,jsonb,text,text,text) from public,anon;
grant execute on function public.import_named_source_priced_promotions(uuid,jsonb,text,text,text) to authenticated;

create or replace function public.sales_promotion_pdf_history(p_offset integer default 0,p_limit integer default 40)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_rows jsonb;
begin
  if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role='admin') then
    raise exception using errcode='42501',message='Sales Tracker administrator required';
  end if;
  if p_offset<0 or p_offset>50000 or p_limit not between 1 and 100 then raise exception using errcode='22023',message='Invalid history page'; end if;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.linked_at desc,h.file_digest,h.branch_id),'[]'::jsonb) into v_rows from (
    select m.file_digest,r.branch_id,b.name as branch_name,m.memo_number,m.campaign,r.source_name,
      r.valid_from,r.valid_to,m.linked_by,coalesce(p.full_name,'Former / unknown user') as importer,
      min(m.linked_at) as linked_at,count(*)::integer as offers,count(*) filter(where r.revoked_at is not null)::integer as revoked_offers
    from public.sales_promotion_pdf_metadata m join public.reviewed_promotions r on r.id=m.promotion_id
      join public.branches b on b.id=r.branch_id left join public.profiles p on p.id=m.linked_by
    where public.can_manage_branch(r.branch_id)
    group by m.file_digest,r.branch_id,b.name,m.memo_number,m.campaign,r.source_name,r.valid_from,r.valid_to,m.linked_by,p.full_name
    order by min(m.linked_at) desc,m.file_digest,r.branch_id,m.campaign,r.source_name,r.valid_from,r.valid_to,m.linked_by
    offset p_offset limit p_limit+1
  ) h;
  return jsonb_build_object('events',v_rows,'hasMore',jsonb_array_length(v_rows)>p_limit);
end;$$;
revoke all on function public.sales_promotion_pdf_history(integer,integer) from public,anon;
grant execute on function public.sales_promotion_pdf_history(integer,integer) to authenticated;

create or replace function public.sales_rename_pdf_promotion(p_branch uuid,p_file_digest text,p_campaign text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_name text:=upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g'))); v_count integer;
begin
  if auth.uid() is null or p_branch is null or not public.can_manage_branch(p_branch)
    or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role='admin') then
    raise exception using errcode='42501',message='Sales Tracker administrator required';
  end if;
  if p_file_digest is null or p_file_digest !~ '^[0-9a-f]{64}$' or p_campaign is null or length(v_name)>80 or v_name='SUBDEALER' then
    raise exception using errcode='22023',message='Invalid PDF or promotion name';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('PDF_METADATA|'||p_branch::text||'|'||p_file_digest,0));
  update public.sales_promotion_pdf_metadata m set campaign=v_name
    where m.file_digest=p_file_digest and m.campaign is distinct from v_name
      and exists(select 1 from public.reviewed_promotions r where r.id=m.promotion_id and r.branch_id=p_branch and r.revoked_at is null);
  get diagnostics v_count=row_count;
  return jsonb_build_object('changed',v_count,'campaign',v_name);
end;$$;
revoke all on function public.sales_rename_pdf_promotion(uuid,text,text) from public,anon;
grant execute on function public.sales_rename_pdf_promotion(uuid,text,text) to authenticated;
notify pgrst,'reload schema';

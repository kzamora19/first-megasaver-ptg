-- Read-only classification evidence, never returns prices or restricted memos.
begin;
create or replace function public.ptg_memo_classification_evidence(p_codes text[])
returns jsonb language sql stable security invoker set search_path='' as $fn$
 with requested as (
  select distinct code barcode from unnest(p_codes) code
  where cardinality(p_codes) between 1 and 200 and code ~ '^[A-Za-z0-9-]{1,64}$'
 ), variants as (
  select barcode,barcode variant from requested
  union
  select barcode,lpad(coalesce(nullif(ltrim(barcode,'0'),''),'0'),width,'0') variant
  from requested cross join generate_series(1,8) width
  where barcode ~ '^[0-9]{1,8}$' and width>=length(coalesce(nullif(ltrim(barcode,'0'),''),'0'))
 ), effective as (
  select v.barcode,upper(btrim(p.brand)) brand,upper(btrim(p.category)) category,m.memo_id,
   public.ptg_period_start(m.period) opens_on,
   dense_rank() over(partition by v.barcode order by public.ptg_period_start(m.period) desc nulls last) rank
  from variants v join public.memo_products p on p.barcode=v.variant
  join public.price_memos m on m.id=p.memo_id
  left join public.ptg_memo_campaigns c on c.memo_number=m.memo_id
  where m.branch_id is null and m.memo_type in ('MEMO_LIST','KIOSK_MEMO_LIST')
  and c.campaign is distinct from 'SUBDEALER' and m.memo_id !~* '^(SUB(CON-|D?20[0-9]{2}-)|PDF-)'
  and coalesce(m.source_file,'') ~* '\.(xlsx|xlsm|xls|csv)$'
  and public.ptg_period_start(m.period)<=(current_timestamp at time zone 'Asia/Manila')::date
  and public.ptg_period_end(m.period)>=public.ptg_period_start(m.period)
  and coalesce(upper(btrim(p.brand)),'') not in ('','UNCLASSIFIED')
  and coalesce(upper(btrim(p.category)),'') not in ('','UNCLASSIFIED')
 ), agreed as (
  select barcode,min(brand) brand,min(category) category,count(distinct (brand,category)) combinations,
   min(memo_id) memo_id,max(opens_on) opens_on
  from effective where rank=1 group by barcode
 ), matched_master as (
  select a.barcode,case when count(distinct upper(btrim(pm.sub_category)))=1 then min(upper(btrim(pm.sub_category))) end sub_category
  from agreed a join variants v on v.barcode=a.barcode join public.product_master pm on pm.barcode=v.variant
  where a.combinations=1 and upper(btrim(pm.brand))=a.brand and upper(btrim(pm.category))=a.category
    and coalesce(upper(btrim(pm.sub_category)),'') not in ('','UNCLASSIFIED')
  group by a.barcode
 )
 select coalesce(jsonb_agg(jsonb_build_object('barcode',r.barcode,'status',case when a.combinations=1 then 'match' when a.combinations>1 then 'conflict' else 'missing' end)
   ||case when a.combinations=1 then jsonb_build_object('brand',a.brand,'category',a.category,
     'sub_category',coalesce(pm.sub_category,''),'evidence',left(a.memo_id||' · '||a.opens_on::text||case when pm.sub_category is not null then ' · matching Product Master subcategory' else '' end,240))
     else '{}'::jsonb end order by r.barcode),'[]'::jsonb)
 from requested r left join agreed a on a.barcode=r.barcode left join matched_master pm on pm.barcode=r.barcode
$fn$;
revoke all on function public.ptg_memo_classification_evidence(text[]) from public,anon,authenticated;
grant execute on function public.ptg_memo_classification_evidence(text[]) to service_role;

-- Fill existing master records only from agreed, unrestricted memo evidence.
create or replace function public.ptg_fill_master_memo_classification(p_codes text[])
returns integer language plpgsql security invoker set search_path='' as $fn$
declare changed integer;
begin
 if cardinality(p_codes) not between 1 and 200 then return 0; end if;
 with evidence as (
   select * from jsonb_to_recordset(public.ptg_memo_classification_evidence(p_codes))
     as e(barcode text,status text,brand text,category text)
   where e.status='match'
     and e.brand not in ('','UNCLASSIFIED','UNKNOWN','N/A','LA','AMERICAN','FISHER','G')
     and e.category not in ('','UNCLASSIFIED','UNKNOWN','N/A')
 )
 update public.product_master p
 set brand=case when coalesce(upper(btrim(p.brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') then e.brand else p.brand end,
     category=case when coalesce(upper(btrim(p.category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') then e.category else p.category end,
     updated_at=now()
 from evidence e where p.barcode=e.barcode
   and (coalesce(upper(btrim(p.brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') or upper(btrim(p.brand))=e.brand)
   and (coalesce(upper(btrim(p.category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') or upper(btrim(p.category))=e.category)
   and (coalesce(upper(btrim(p.brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A')
     or coalesce(upper(btrim(p.category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A'));
 get diagnostics changed=row_count;
 return changed;
end $fn$;
revoke all on function public.ptg_fill_master_memo_classification(text[]) from public,anon,authenticated;
grant execute on function public.ptg_fill_master_memo_classification(text[]) to service_role;

-- Covers legacy and reviewed memo writers without cross-project credentials.
create or replace function public.ptg_enrich_master_after_memo_insert()
returns trigger language plpgsql security invoker set search_path='' as $fn$
declare part text[];
begin
 for part in
   with codes as (
     select distinct p.barcode from public.product_master p
     join (select distinct barcode from inserted_memo_rows) m
       on public.ptg_srp_barcode_key(p.barcode)=public.ptg_srp_barcode_key(m.barcode)
     where coalesce(upper(btrim(p.brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A')
        or coalesce(upper(btrim(p.category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A')
   ), numbered as (select barcode,(row_number() over(order by barcode)-1)/200 as batch from codes)
   select array_agg(barcode order by barcode) from numbered group by batch order by batch
 loop
   perform public.ptg_fill_master_memo_classification(part);
 end loop;
 return null;
end $fn$;
revoke all on function public.ptg_enrich_master_after_memo_insert() from public,anon,authenticated;
grant execute on function public.ptg_enrich_master_after_memo_insert() to service_role;
drop trigger if exists ptg_enrich_master_after_memo_insert on public.memo_products;
create trigger ptg_enrich_master_after_memo_insert after insert on public.memo_products
 referencing new table as inserted_memo_rows for each statement
 execute function public.ptg_enrich_master_after_memo_insert();

-- Inventory-only imports cannot erase existing valid metadata.
create or replace function public.ptg_preserve_master_classification()
returns trigger language plpgsql security invoker set search_path='' as $fn$
begin
 if coalesce(upper(btrim(new.brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') then new.brand:=old.brand; end if;
 if coalesce(upper(btrim(new.category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') then new.category:=old.category; end if;
 if coalesce(upper(btrim(new.sub_category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A') then new.sub_category:=old.sub_category; end if;
 return new;
end $fn$;
revoke all on function public.ptg_preserve_master_classification() from public,anon,authenticated;
grant execute on function public.ptg_preserve_master_classification() to service_role;
drop trigger if exists ptg_preserve_master_classification on public.product_master;
create trigger ptg_preserve_master_classification before update of brand,category,sub_category on public.product_master
 for each row execute function public.ptg_preserve_master_classification();


-- Covers the reverse import order: stock/product-master reports may arrive after
-- a memo. Only missing fields qualify. Recursive updates are deliberately skipped.
create or replace function public.ptg_enrich_master_after_catalog_write()
returns trigger language plpgsql security invoker set search_path='' as $fn$
declare part text[];
begin
 if pg_trigger_depth()>1 then return null; end if;
 for part in
   with codes as (
     select distinct barcode from changed_master_rows
     where coalesce(upper(btrim(brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A')
        or coalesce(upper(btrim(category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A')
   ), numbered as (select barcode,(row_number() over(order by barcode)-1)/200 as batch from codes)
   select array_agg(barcode order by barcode) from numbered group by batch order by batch
 loop
   perform public.ptg_fill_master_memo_classification(part);
 end loop;
 return null;
end $fn$;
revoke all on function public.ptg_enrich_master_after_catalog_write() from public,anon,authenticated;
grant execute on function public.ptg_enrich_master_after_catalog_write() to service_role;
drop trigger if exists ptg_enrich_master_after_catalog_insert on public.product_master;
create trigger ptg_enrich_master_after_catalog_insert after insert on public.product_master
 referencing new table as changed_master_rows for each statement
 execute function public.ptg_enrich_master_after_catalog_write();
drop trigger if exists ptg_enrich_master_after_catalog_update on public.product_master;
create trigger ptg_enrich_master_after_catalog_update after update on public.product_master
 referencing new table as changed_master_rows for each statement
 execute function public.ptg_enrich_master_after_catalog_write();


-- Explicit paginated backfill for records created before these import hooks.
-- Run only with verified recovery coverage and a reviewed release. Scanning
-- unresolved barcodes advances the cursor, even when no trustworthy memo exists.
create or replace function public.ptg_backfill_master_memo_classification(p_after text default null,p_scan_limit integer default 200)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare codes text[]; next_cursor text; changed integer;
begin
 if p_scan_limit is null or p_scan_limit not between 1 and 200 then
   raise exception using errcode='22023',message='Backfill scan limit must be 1–200';
 end if;
 select array_agg(barcode order by barcode),max(barcode) into codes,next_cursor from (
   select distinct p.barcode from public.product_master p
   where (p_after is null or p.barcode>p_after)
    and (coalesce(upper(btrim(p.brand)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A')
     or coalesce(upper(btrim(p.category)),'') in ('','UNCLASSIFIED','UNKNOWN','N/A'))
   order by p.barcode limit p_scan_limit
 ) page;
 if coalesce(cardinality(codes),0)=0 then
   return jsonb_build_object('scanned',0,'corrected',0,'next_cursor',p_after,'done',true);
 end if;
 changed:=public.ptg_fill_master_memo_classification(codes);
 return jsonb_build_object('scanned',cardinality(codes),'corrected',changed,'next_cursor',next_cursor,'done',cardinality(codes)<p_scan_limit);
end $fn$;
revoke all on function public.ptg_backfill_master_memo_classification(text,integer) from public,anon,authenticated;
grant execute on function public.ptg_backfill_master_memo_classification(text,integer) to service_role;

commit;

-- One-time deployment data migration, not a user impersonation or new price approval.
-- Source proof: independently extracted original PDF table cells, sorted distinct
-- page/barcode/model/category/remarks/eight centavo fields. Condura's two exact
-- repeats deduplicated. Detached LG remarks are explicitly excluded.
-- Do not modify the existing PTG memo or Sales Tracker history.
create table promotion_registry.legacy_migration_receipts (
 memo_id uuid primary key references promotion_registry.memos(id) on delete restrict,
 -- Keep the historical identifier without introducing a new restriction on legacy retention.
 legacy_memo_id uuid not null unique,
 file_digest text not null unique check(file_digest ~ '^[0-9a-f]{64}$'),
 verified_row_hash text not null check(verified_row_hash ~ '^[0-9a-f]{64}$'),
 verified_count int not null check(verified_count>0),
 printed_count int not null check(printed_count>=verified_count),
 page_ranges text not null,
 actor uuid not null,
 actor_kind text not null default 'deployment_migration' check(actor_kind='deployment_migration'),
 migrated_at timestamptz not null default now()
);
alter table promotion_registry.legacy_migration_receipts enable row level security;
revoke all on promotion_registry.legacy_migration_receipts from public,anon,authenticated;
grant select on promotion_registry.legacy_migration_receipts to service_role;

create temporary table verified_payday_proof(memo_number text primary key,digest text unique,expected_count int,expected_hash text,ranges text) on commit drop;
insert into verified_payday_proof values
 ('MKGT-58','0cd0c686580adf5ace8db66760acf985c5e539f975b7725a6a1e731e132b3843',38,'9a8fa177840cac93c836327e209bd637787156ba652e422c4bb6d523f33c8b0f','1:00044203-00055742,2:00055743-00064469'),
 ('MKGT-59','0aeb2ca9da4f366c9d37d3665692539e2a3019c8c9ad243767ab39d3ce62ba7f',33,'62a0191d56170c1246d160b71464c55ac75139912a5681bf18fca9eab81e7278','1:00052831-00058270,2:00058599-00064459'),
 ('MKGT-61','2c1b5b409da8ffcffd00dbd332d28a2142309325c122df71cabfcef9d514c9a2',140,'7d3dfb3303808a520376223790d503e4af85cac2b6acea1c80be85c0203a4b87','1:00025457-00041859,2:00041940-00050443,3:00051416-00053678,4:00053679-00055754,5:00055898-00058376,6:00059084-00061868,7:00062248-00065719'),
 ('MKGT-62','9f27b4dbc0f7645b3b3a4fa663785e8cdfe12941bb560ef05246a860aff2a931',67,'8e5bdcd03d630db7fce1d0897fdc6eb430b6c9aa6afbba012bfcec99871bc0d0','1:00037627-00042247,2:00043370-00052858,3:00053327-00059672,4:00059944-00064990'),
 ('MKGT-63','249eb68c91a0a5bb89ae8e4007514f6eead9e85795821804429b5cb93b542555',19,'39b55ca1c520a9e580c7e319fb556b1dc8b29c79273c8305061532fb4ba17c6a','1:00019146-00036753,2:00037053-00064685'),
 ('MKGT-64','9db5ede683af86ba119bcfa5c2394a343679e6bc1d909d690800d54bf31d9646',23,'93eb4db42e9e858f3ce8740f64570d530d3e3595b562daef759da5ba73b8bcb1','1:00034104-00034964,2:00035043-00058146,3:00058147-00061416'),
 ('MKGT-65','8b5ff5dea747b6d3bc536119447df1d2c8b0e7beea9e66a182b4363f92891615',30,'9cb7e1a264c1d420231fb4e751a14f0a34fe782aaf0e7e7a7dd8cbca6452af19','1:00059223-00060702,2:00062588-00064919'),
 ('MKGT-66','2be20ee300a4f7c9c8d5dc76abf722f6ccb0614fa2ff365268fceb3a72edc8d5',81,'fa57853cbd6e1cdb9f4bb6d4eab3e9f6a2c4aa6beeeeb71eb8167a26b891b0b2','1:00038875-00048528,2:00048645-00054267,3:00054479-00060029,4:00060030-00064981'),
 ('MKGT-67','a980e985ba21102b0922f420ccac273871c16a3b0ffaf8ba188045928db9f1fc',111,'e0cdc0d407e4208599589ce6cc3a4562fce6b819e7d8492b7f5980c73270d0a6','1:00043929-00049857,2:00049984-00055028,3:00055029-00057513,4:00057514-00059255,5:00059271-00061701,6:00061702-00064257,7:00064258-00065395'),
 ('MKGT-70','15228ffe5132bc51fda2a8ae425503c289fcf280935a0fa6bdb9d6da7e9194cf',49,'2ad569b8132ced67c7525cd3f604f948a446660bec913bba3f998cce2afb4332','1:00033929-00050347,2:00050348-00058975,3:00059591-00064693'),
 ('MKGT-71','0247f53524ee82ba9adeacf33644537742b545db891ed954ab43a4ae89528aec',41,'0b291001b61d742e22c673a034b2c224c8dfce656d3f004084aace198d3db891','1:00031667-00048670,2:00048702-00057986,3:00058346-00060714'),
 ('MKGT-72','dad61b3d5043588f4f14df4effd54a5435fd91106c06ef07dbbf6a509798a44d',119,'e4134725b3f6f4eb73baabdb39fc9825191dcd5b9e2f427a8a7b7265650eb0a3','1:00035988-00048466,2:00048467-00051441,3:00051442-00054609,4:00054610-00058546,5:00058980-00063795,6:00063796-00065693'),
 ('MKGT-73','2ef9efd8f493e53c03cdfa377b769eb566afeeeb17b569d178f9afaa17573b27',70,'f761932daae235c9edbd09f321963d3bdbd10150cd0937fda19e2c88b08f0c35','1:00039258-00051762,2:00051763-00060968,3:00060969-00064460,4:00064947-00064947');

create temporary table verified_payday_rows on commit drop as
with ranges as (
 select s.*,split_part(v,':',1)::int source_page,split_part(split_part(v,':',2),'-',1) lower_code,split_part(split_part(v,':',2),'-',2) upper_code
 from verified_payday_proof s cross join lateral unnest(string_to_array(s.ranges,',')) v
)
select s.memo_number,s.digest,s.expected_count,s.expected_hash,s.ranges,s.source_page,
 m.id legacy_memo_id,m.source_file,p.id legacy_product_id,p.barcode,p.model,p.brand,p.category,
 regexp_replace(trim(case when p.remarks=p.category then '' else coalesce(p.remarks,'') end),'\s+',' ','g') row_remarks,
 p.srp,p.cash_payment,p.tag_this,p.months_6,p.months_9,p.months_12,p.months_18,p.months_24,
 concat_ws('|',s.source_page,p.barcode,regexp_replace(trim(p.model),'\s+',' ','g'),regexp_replace(trim(p.category),'\s+',' ','g'),
 regexp_replace(trim(case when p.remarks=p.category then '' else coalesce(p.remarks,'') end),'\s+',' ','g'),
 round(coalesce(p.srp,0)*100)::bigint::text,round(coalesce(p.cash_payment,0)*100)::bigint::text,round(coalesce(p.tag_this,0)*100)::bigint::text,round(coalesce(p.months_6,0)*100)::bigint::text,round(coalesce(p.months_9,0)*100)::bigint::text,round(coalesce(p.months_12,0)*100)::bigint::text,round(coalesce(p.months_18,0)*100)::bigint::text,round(coalesce(p.months_24,0)*100)::bigint::text) row_text
from ranges s join public.price_memos m on m.memo_id='PDF-'||encode(sha256(convert_to(s.digest||'|2026-11-28 to 2026-11-30','UTF8')),'hex') and m.period='2026-11-28 to 2026-11-30'
join public.ptg_memo_campaigns c on c.memo_number=m.memo_id and c.campaign='PAYDAY SALE'
join public.memo_products p on p.memo_id=m.id and p.barcode between s.lower_code and s.upper_code;

do $migration$
declare s record; v_actor uuid:=gen_random_uuid(); v_memo uuid; v_count int; v_hash text; v_legacy uuid;
begin
 -- Serialize same-file imports with existing application import advisory locks.
 for s in select * from pg_temp.verified_payday_proof order by digest loop
  perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||s.digest,0));
 end loop;
 if exists(select 1 from promotion_registry.memos m join pg_temp.verified_payday_proof p on p.digest=m.file_digest) then
  raise exception 'Central source already exists; reconcile before running migration';
 end if;
 if (select count(*) from pg_temp.verified_payday_rows)<>821
   or (select count(distinct legacy_product_id) from pg_temp.verified_payday_rows)<>821
   or exists(select 1 from pg_temp.verified_payday_rows where
     barcode is null or model is null or length(btrim(model))=0 or length(btrim(model))>500 or brand is null or category is null
     or srp is null or srp<=0 or cash_payment is null or cash_payment<=0 or tag_this is null or tag_this<=0
     or least(months_6,months_9,months_12,months_18,months_24)<=0 or num_nulls(months_6,months_9,months_12,months_18,months_24)>0) then
  raise exception 'Verified row count or source price validation changed';
 end if;
 for s in select * from pg_temp.verified_payday_proof order by memo_number loop
  select count(*),encode(sha256(convert_to(string_agg(row_text,chr(10) order by row_text collate "C"),'UTF8')),'hex')
  into v_count,v_hash from pg_temp.verified_payday_rows r where r.digest=s.digest;
  if v_count<>s.expected_count or v_hash is distinct from s.expected_hash then
   raise exception 'Original source cell proof changed for %',s.memo_number;
  end if;
  select distinct legacy_memo_id into strict v_legacy from pg_temp.verified_payday_rows where digest=s.digest;
  -- Ensure the page ranges covered every row in the legacy memo.
  if (select count(*) from public.memo_products where memo_id=v_legacy)<>s.expected_count then
    raise exception 'Legacy row count changed for %',s.memo_number;
  end if;
  insert into promotion_registry.memos(file_digest,source_file,memo_number,campaign,applicability,branch_codes,created_by)
  select s.digest,m.source_file,s.memo_number,'PAYDAY SALE','all','{}'::text[],v_actor from public.price_memos m where m.id=v_legacy returning id into v_memo;
  insert into promotion_registry.offers(memo_id,source_key,barcode,description,brand,category,valid_from,valid_to,source_page,source_excerpt,memo_srp,cash_price,tag_price,installments,restrictions,created_by)
  select v_memo,encode(sha256(convert_to(row_text,'UTF8')),'hex'),barcode,model,brand,category,'2026-11-28'::date,'2026-11-30'::date,source_page,
   'Verified PDF table fields (normalized transcription; brand from existing PTG catalog): barcode '||barcode||'; model '||model||'; category '||category||'; SRP '||srp||'; cash payment only '||cash_payment||'; Tag This '||tag_this||'; 6/9/12/18/24-month totals '||months_6||'/'||months_9||'/'||months_12||'/'||months_18||'/'||months_24||'; row remarks: '||row_remarks,
   srp,cash_payment,tag_this,
   jsonb_build_array(jsonb_build_object('months',6,'basis','total','amount',months_6),jsonb_build_object('months',9,'basis','total','amount',months_9),jsonb_build_object('months',12,'basis','total','amount',months_12),jsonb_build_object('months',18,'basis','total','amount',months_18),jsonb_build_object('months',24,'basis','total','amount',months_24)),
   'Printed headings: MAX DISCOUNT / CASH PAYMENT ONLY; CARD / DEFERRED / CASH TERM / H.C / TAG THIS; 6/9/12/18/24 Months 0% / H.C / CARD INSTALLMENT. Review payment and fulfillment eligibility before use.'||case when row_remarks='' then '' else ' | Row remarks: '||row_remarks end,v_actor
   from pg_temp.verified_payday_rows where digest=s.digest;
  get diagnostics v_count=row_count;
  if v_count<>s.expected_count then raise exception 'Import count differs for %',s.memo_number;end if;
  insert into promotion_registry.legacy_migration_receipts(memo_id,legacy_memo_id,file_digest,verified_row_hash,verified_count,printed_count,page_ranges,actor)
  values(v_memo,v_legacy,s.digest,s.expected_hash,s.expected_count,s.expected_count+case when s.memo_number='MKGT-67' then 2 else 0 end,s.ranges,v_actor);
  insert into promotion_registry.audit(memo_id,actor,action,details)
  values(v_memo,v_actor,'import',jsonb_build_object('actor_kind','deployment_migration','event','verified_payday_legacy_migration','added',v_count,
   'file_digest',s.digest,'source_row_hash',s.expected_hash,'legacy_memo_id',v_legacy,'source_page_ranges',s.ranges,
   'identical_repeats',case when s.memo_number='MKGT-67' then 2 else 0 end,'payment_terms','preserved; separate usage approval required','source_excerpt','normalized transcription of independently verified cells'));
 end loop;
 if (select count(*) from promotion_registry.legacy_migration_receipts)<>13 or
   (select count(*) from promotion_registry.offers o join promotion_registry.legacy_migration_receipts m on m.memo_id=o.memo_id)<>821 then
   raise exception 'Unexpected verified migration total';
 end if;
end;$migration$;

-- Prevent the browser importer from generating additional identities for the
-- already verified same PDF (source excerpt normalization differs). Exact
-- matching reimports are accepted only if the whole memo still matches.
create function promotion_registry.guard_verified_memo_insert() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if exists(select 1 from promotion_registry.legacy_migration_receipts r where r.memo_id=new.memo_id) then
  raise exception using errcode='22023',message='Verified source already imported. Review the existing central memo rather than creating another source identity.';
 end if;
 return new;
end;$$;
revoke all on function promotion_registry.guard_verified_memo_insert() from public,anon,authenticated;
create trigger registry_verified_memo_insert_guard before insert on promotion_registry.offers for each row execute function promotion_registry.guard_verified_memo_insert();

-- Preserve the standard authenticated System Admin import path. A verified
-- memo can only be retried as an exact complete source-cell proof.
alter function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) set schema promotion_registry;
create function public.promotion_registry_import_memo(p_actor uuid,p_digest text,p_file text,p_number text,p_campaign text,p_scope text,p_codes text[],p_offers jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_receipt promotion_registry.legacy_migration_receipts%rowtype; v_memo promotion_registry.memos%rowtype; v_count int; v_hash text;
begin
 perform promotion_registry.require_admin(p_actor);
 perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||coalesce(p_digest,''),0));
 select * into v_receipt from promotion_registry.legacy_migration_receipts where file_digest=p_digest;
 if not found then
  return promotion_registry.promotion_registry_import_memo(p_actor,p_digest,p_file,p_number,p_campaign,p_scope,p_codes,p_offers);
 end if;
 select * into strict v_memo from promotion_registry.memos where id=v_receipt.memo_id;
 if (v_memo.memo_number,v_memo.campaign,v_memo.applicability,v_memo.branch_codes)
 is distinct from (coalesce(p_number,''),upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g'))),p_scope,p_codes)
 or jsonb_typeof(p_offers) is distinct from 'array' then
  raise exception using errcode='22023',message='Verified source already imported with different metadata; review existing central memo.';
 end if;
 if jsonb_array_length(p_offers) not between 1 and 3000 then raise exception using errcode='22023',message='Complete verified source required';end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) x
   where x.valid_from is distinct from '2026-11-28'::date or x.valid_to is distinct from '2026-11-30'::date
   or x.source_page is null or x.barcode is null or x.description is null or x.category is null
   or x.memo_srp is null or x.cash_price is null or x.tag_price is null
   or jsonb_typeof(x.installments) is distinct from 'array') then
  raise exception using errcode='22023',message='Verified source fields differ; review existing central memo.';
 end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) x
   where jsonb_array_length(x.installments)<>5 or
    (select count(distinct (v->>'months')::int) from jsonb_array_elements(x.installments) v
      where (v->>'months')::int in (6,9,12,18,24) and v->>'basis' in ('monthly','total') and (v->>'amount')::numeric>0)<>5) then
   raise exception using errcode='22023',message='Verified installment terms differ; review existing central memo.';
 end if;
 with canonical as (
 select distinct concat_ws('|',x.source_page,x.barcode,regexp_replace(trim(x.description),'\s+',' ','g'),regexp_replace(trim(x.category),'\s+',' ','g'),
 regexp_replace(trim(coalesce(x.restrictions,'')),'\s+',' ','g'),
 round(x.memo_srp*100)::bigint::text,round(x.cash_price*100)::bigint::text,round(x.tag_price*100)::bigint::text,
 (select round((v->>'amount')::numeric*case when v->>'basis'='monthly' then 6 else 1 end*100)::bigint::text from jsonb_array_elements(x.installments) v where (v->>'months')::int=6),
 (select round((v->>'amount')::numeric*case when v->>'basis'='monthly' then 9 else 1 end*100)::bigint::text from jsonb_array_elements(x.installments) v where (v->>'months')::int=9),
 (select round((v->>'amount')::numeric*case when v->>'basis'='monthly' then 12 else 1 end*100)::bigint::text from jsonb_array_elements(x.installments) v where (v->>'months')::int=12),
 (select round((v->>'amount')::numeric*case when v->>'basis'='monthly' then 18 else 1 end*100)::bigint::text from jsonb_array_elements(x.installments) v where (v->>'months')::int=18),
 (select round((v->>'amount')::numeric*case when v->>'basis'='monthly' then 24 else 1 end*100)::bigint::text from jsonb_array_elements(x.installments) v where (v->>'months')::int=24)) row_text
 from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) x
 )
 select count(*),encode(sha256(convert_to(string_agg(row_text,chr(10) order by row_text collate "C"),'UTF8')),'hex') into v_count,v_hash from canonical;
 if v_count<>v_receipt.verified_count or v_hash is distinct from v_receipt.verified_row_hash
 or (select count(*) from promotion_registry.offers where memo_id=v_memo.id and revoked_at is null)<>v_receipt.verified_count then
  raise exception using errcode='22023',message='Verified source already imported; extracted rows or terms differ. Review the original and existing central offers; no duplicates added.';
 end if;
 insert into promotion_registry.audit(memo_id,actor,action,details) values(v_memo.id,p_actor,'retry',jsonb_build_object('added',0,'skipped',jsonb_array_length(p_offers),'verified_source',true,'source_row_hash',v_hash));
 return jsonb_build_object('memo_id',v_memo.id,'added',0,'skipped',jsonb_array_length(p_offers),'verified_source',true);
end;$$;
revoke all on function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) from public,anon,authenticated;
grant execute on function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) to service_role;

notify pgrst,'reload schema';

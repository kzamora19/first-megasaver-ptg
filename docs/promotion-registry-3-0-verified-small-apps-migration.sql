-- Verified Pre-Christmas source rows, no invented SRP or cash-only amount.
-- No raw selling prices are committed: use independently verified proof hashes.
alter table promotion_registry.legacy_migration_receipts add column proof_kind text not null default 'payday' check(proof_kind in ('payday','small_apps'));
alter table promotion_registry.legacy_migration_receipts add column source_exceptions int not null default 0 check(source_exceptions>=0);
create table promotion_registry.legacy_source_exceptions (
 id uuid primary key default gen_random_uuid(),
 memo_id uuid not null references promotion_registry.memos(id) on delete restrict,
 source_page integer not null check(source_page>0),
 barcode text not null,
 description text not null,
 remarks text not null,
 months integer not null check(months=12),
 amount numeric not null check(amount>0 and amount=round(amount,2)),
 printed_repeats integer not null default 1 check(printed_repeats>0),
 reason text not null default 'Installment-only row; no printed Tag This amount. Review before sale or printing.',
 unique(memo_id,source_page,barcode,description,amount)
);
alter table promotion_registry.legacy_source_exceptions enable row level security;
revoke all on promotion_registry.legacy_source_exceptions from public,anon,authenticated;
grant select on promotion_registry.legacy_source_exceptions to service_role;

create temporary table verified_small_apps_proof(kind text primary key,digest text unique,expected_count int,printed_count int,expected_hash text,page1 text,page2 text) on commit drop;
insert into verified_small_apps_proof values
 ('BUY1','e5d049e852158cb9a45ace850467c5635fa12e298615df06a693b765f6035ce8',26,26,'ca6116298f0da2e4552621d3f356a24d3e2f5dbee9f9ce114020fa9f913bf5d7','',''),
 ('BUY5','8bfd87199586d4f13c5c5c6cfd45cc995b4491613361d4eb21e159374ff1776c',44,58,'15a7ccb140e6a5efa00b861b9e411a8e9e5bc20415db729127568cc5617fc806','00065424,00065425,00065426,00065428,00065430,00065433,00065434,00065436,00065437,00065439,00065440,00065441,00065442,00065444,00065446,00065447,00065448,00065453,00065455,00065457,00065459,00065463,00065465','00059161,00059162,00061500,00061501,00061502,00061503,00065293,00065294,00065295,00065296,00065461,00065466,00065467,00065469,00065470,00065471,00065472,00065473,00065502,00065503'),
 ('BELOW','6149068d1c986dbdde49f19ba3da919d25ae874e10f5429bf9d0ce8f3958260d',58,59,'3adb0e8f6e1bf522c351aac60e5b630e68169b7476eb4411da12d34a2fd1a6de','00018385,00022968,00027358,00030765,00031164,00033878,00035152,00044925,00050056,00050100,00052423,00052432,00052588,00052685,00053752,00053936,00054749,00055383,00055399,00055417,00056679,00056681,00057224,00057849,00058044,00062663,00064021,00064029,00064876,00065003,00065051','00010851,00032456,00033735,00039560,00041520,00042856,00047499,00048147,00049320,00049921,00051079,00052643,00052686,00054415,00054495,00055324,00055425,00057407,00057633,00057772,00057920,00059367,00060981,00062250,00063968,00064023');
create temporary table verified_small_apps_rows on commit drop as
with source as (
 select s.*,m.id legacy_memo_id,m.source_file,p.id legacy_product_id,p.barcode,p.model,p.brand,p.category,p.remarks,p.srp,p.cash_payment,p.tag_this,p.months_6,p.months_9,p.months_12,p.months_18,p.months_24,
 case when s.kind='BUY1' or p.barcode=any(string_to_array(s.page1,',')) then 1 when p.barcode=any(string_to_array(s.page2,',')) then 2 else 0 end as source_page
 from verified_small_apps_proof s join public.price_memos m on m.memo_id='PDF-'||encode(sha256(convert_to(s.digest||'|2026-10-01 to 2026-12-31','UTF8')),'hex') and m.period='2026-10-01 to 2026-12-31'
 join public.memo_products p on p.memo_id=m.id
)
select s.*,concat_ws('|',source_page,barcode,regexp_replace(trim(model),'\s+',' ','g'),regexp_replace(trim(category),'\s+',' ','g'),regexp_replace(trim(remarks),'\s+',' ','g'),round(coalesce(srp,0)*100)::bigint::text,round(coalesce(tag_this,0)*100)::bigint::text,round(coalesce(months_12,0)*100)::bigint::text) row_text
from source s;

do $migrate$
declare s record; v_actor uuid:=gen_random_uuid(); v_memo uuid; v_count int; v_hash text; v_legacy uuid; v_terms text;
begin
 for s in select * from pg_temp.verified_small_apps_proof order by digest loop perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||s.digest,0));end loop;
 if exists(select 1 from promotion_registry.memos m join pg_temp.verified_small_apps_proof p on p.digest=m.file_digest) then raise exception 'Central source already exists';end if;
 if (select count(*) from pg_temp.verified_small_apps_rows)<>128 or (select count(distinct legacy_product_id) from pg_temp.verified_small_apps_rows)<>128
 or exists(select 1 from pg_temp.verified_small_apps_rows where source_page=0 or tag_this is null or tag_this<=0 or coalesce(cash_payment,0)<>0
 or coalesce(months_6,0)<>0 or coalesce(months_9,0)<>0 or coalesce(months_18,0)<>0 or coalesce(months_24,0)<>0 or model is null or category is null or remarks is null
 or (kind='BUY1' and (srp is null or srp<=0)) or (kind<>'BUY1' and coalesce(srp,0)<>0)) then raise exception 'Verified source fields changed';end if;
 for s in select * from pg_temp.verified_small_apps_proof order by kind loop
  select count(*),encode(sha256(convert_to(string_agg(row_text,chr(10) order by row_text collate "C"),'UTF8')),'hex') into v_count,v_hash from pg_temp.verified_small_apps_rows where digest=s.digest;
  if v_count<>s.expected_count or v_hash is distinct from s.expected_hash then raise exception 'Source proof changed: %',s.kind;end if;
  select distinct legacy_memo_id into strict v_legacy from pg_temp.verified_small_apps_rows where digest=s.digest;
  if (select count(*) from public.memo_products where memo_id=v_legacy)<>s.expected_count then raise exception 'Legacy count changed';end if;
  v_terms:=case s.kind when 'BUY1' then 'Printed heading: TAG THIS. Period retained from existing PTG memo; no period printed in source PDF. Verify date and bundle composition before use.'
    when 'BUY5' then 'Printed headings: CASH / TAG THIS and 12 MOS (separate columns). Verify bundle composition and applicable payment method before use.'
    else 'Printed heading: CASH / TAG THIS. Verify applicable promotional terms before use.' end;
  insert into promotion_registry.memos(file_digest,source_file,memo_number,campaign,applicability,branch_codes,created_by)
  select s.digest,m.source_file,'','','all','{}'::text[],v_actor from public.price_memos m where m.id=v_legacy returning id into v_memo;
  insert into promotion_registry.offers(memo_id,source_key,barcode,description,brand,category,valid_from,valid_to,source_page,source_excerpt,memo_srp,cash_price,tag_price,installments,restrictions,created_by)
  select v_memo,encode(sha256(convert_to(row_text,'UTF8')),'hex'),barcode,model,coalesce(brand,''),category,'2026-10-01'::date,'2026-12-31'::date,source_page,
   'Verified PDF table fields (normalized transcription; brand from existing PTG catalog): barcode '||barcode||'; model '||model||'; category '||category||'; remarks '||remarks||'; SRP '||coalesce(nullif(srp,0)::text,'not printed')||'; Tag This '||tag_this||'; 12-month total '||coalesce(nullif(months_12,0)::text,'not printed'),
   nullif(srp,0),null,tag_this,case when months_12>0 then jsonb_build_array(jsonb_build_object('months',12,'basis','total','amount',months_12)) else '[]'::jsonb end,
   v_terms||' | Row remarks: '||remarks,v_actor
  from pg_temp.verified_small_apps_rows where digest=s.digest;
  get diagnostics v_count=row_count;
  if v_count<>s.expected_count then raise exception 'Import count mismatch';end if;
  insert into promotion_registry.legacy_migration_receipts(memo_id,legacy_memo_id,file_digest,verified_row_hash,verified_count,printed_count,page_ranges,actor,proof_kind,source_exceptions)
  values(v_memo,v_legacy,s.digest,s.expected_hash,s.expected_count,s.printed_count,'1:'||s.page1||';2:'||s.page2,v_actor,'small_apps',case when s.kind='BUY5' then 14 else 0 end);
  insert into promotion_registry.audit(memo_id,actor,action,details) values(v_memo,v_actor,'import',jsonb_build_object('actor_kind','deployment_migration','event','verified_small_apps_legacy_migration','added',v_count,'file_digest',s.digest,'source_row_hash',s.expected_hash,'legacy_memo_id',v_legacy,'printed_rows',s.printed_count,'installment_only_printed_rows',case when s.kind='BUY5' then 14 else 0 end,'identical_repeats',case when s.kind='BELOW' then 1 else 0 end,'date_origin',case when s.kind='BUY1' then 'existing PTG memo period; review required' else 'printed source' end,'source_excerpt','normalized verified table cells'));
 end loop;
 if (select count(*) from promotion_registry.legacy_migration_receipts where proof_kind='small_apps')<>3 or (select count(*) from promotion_registry.offers o join promotion_registry.legacy_migration_receipts m on m.memo_id=o.memo_id where m.proof_kind='small_apps')<>128 then raise exception 'Unexpected migration total';end if;
end;$migrate$;

-- Keep all existing source-import checks and the Payday proof unchanged.
alter function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) rename to promotion_registry_import_verified_payday;
alter function public.promotion_registry_import_verified_payday(uuid,text,text,text,text,text,text[],jsonb) set schema promotion_registry;
create function public.promotion_registry_import_memo(p_actor uuid,p_digest text,p_file text,p_number text,p_campaign text,p_scope text,p_codes text[],p_offers jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_receipt promotion_registry.legacy_migration_receipts%rowtype; v_memo promotion_registry.memos%rowtype; v_count int; v_hash text;
begin
 perform promotion_registry.require_admin(p_actor);
 perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||coalesce(p_digest,''),0));
 select * into v_receipt from promotion_registry.legacy_migration_receipts where file_digest=p_digest and proof_kind='small_apps';
 if not found then return promotion_registry.promotion_registry_import_verified_payday(p_actor,p_digest,p_file,p_number,p_campaign,p_scope,p_codes,p_offers);end if;
 select * into strict v_memo from promotion_registry.memos where id=v_receipt.memo_id;
 if (v_memo.memo_number,v_memo.campaign,v_memo.applicability,v_memo.branch_codes) is distinct from (coalesce(p_number,''),upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g'))),p_scope,p_codes)
 or jsonb_typeof(p_offers) is distinct from 'array' then raise exception using errcode='22023',message='Verified source already imported with different metadata; review existing central memo.';end if;
 if jsonb_array_length(p_offers) not between 1 and 3000 then raise exception using errcode='22023',message='Complete verified source required';end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) x
 where x.valid_from is distinct from '2026-10-01'::date or x.valid_to is distinct from '2026-12-31'::date
 or x.source_page is null or x.barcode is null or x.description is null or x.category is null or x.tag_price is null or x.tag_price<=0 or coalesce(x.cash_price,0)<>0
 or jsonb_typeof(x.installments) is distinct from 'array') then raise exception using errcode='22023',message='Verified source fields differ; review existing central memo.';end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) x
 where jsonb_array_length(x.installments)>1 or exists(select 1 from jsonb_array_elements(x.installments) t where (t->>'months')::int is distinct from 12 or coalesce(t->>'basis','') not in ('total','monthly') or coalesce((t->>'amount')::numeric,0)<=0)) then raise exception using errcode='22023',message='Verified installment terms differ; review existing central memo.';end if;
 with canonical as (
 select distinct concat_ws('|',x.source_page,case when x.barcode~'^[0-9]{1,7}$' then lpad(x.barcode,8,'0') else x.barcode end,regexp_replace(trim(x.description),'\s+',' ','g'),regexp_replace(trim(x.category),'\s+',' ','g'),
 regexp_replace(trim(case when coalesce(x.restrictions,'')='' and x.category in ('BUNDLE','BUY1 GET1') then x.category else coalesce(x.restrictions,'') end),'\s+',' ','g'),
 round(coalesce(x.memo_srp,0)*100)::bigint::text,round(x.tag_price*100)::bigint::text,
 coalesce((select round((t->>'amount')::numeric*case when t->>'basis'='monthly' then 12 else 1 end*100)::bigint::text from jsonb_array_elements(x.installments) t),'0')) row_text
 from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) x
 )
 select count(*),encode(sha256(convert_to(string_agg(row_text,chr(10) order by row_text collate "C"),'UTF8')),'hex') into v_count,v_hash from canonical;
 if v_count<>v_receipt.verified_count or v_hash is distinct from v_receipt.verified_row_hash or (select count(*) from promotion_registry.offers where memo_id=v_memo.id and revoked_at is null)<>v_receipt.verified_count then
  raise exception using errcode='22023',message='Verified source already imported; extracted rows or terms differ. Review original and existing central offers; no duplicates added.';end if;
 insert into promotion_registry.audit(memo_id,actor,action,details) values(v_memo.id,p_actor,'retry',jsonb_build_object('added',0,'skipped',jsonb_array_length(p_offers),'verified_source',true,'source_row_hash',v_hash));
 return jsonb_build_object('memo_id',v_memo.id,'added',0,'skipped',jsonb_array_length(p_offers),'verified_source',true);
end;$$;
revoke all on function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) from public,anon,authenticated;
grant execute on function public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb) to service_role;
notify pgrst,'reload schema';
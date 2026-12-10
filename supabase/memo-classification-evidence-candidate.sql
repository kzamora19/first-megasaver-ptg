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
commit;

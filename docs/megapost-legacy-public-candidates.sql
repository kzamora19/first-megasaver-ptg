-- MegaPost only: project existing PTG public-price candidates; no sale price writes.
-- Active offers use the exact existing PTG selection/ranking rules, with no subdealer mode.
begin;
create or replace function public.megapost_legacy_public_candidates(p_branch text,p_barcode text,p_scope text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare branch_id_value uuid; first_page jsonb; result jsonb;
begin
 select id into branch_id_value from public.branches where branch_code=p_branch and status='ACTIVE' and operational_status='ON';
 if branch_id_value is null or p_barcode is null or length(btrim(p_barcode)) not between 1 and 80 or p_scope not in ('active','upcoming','expired','all','regular') then
  return '[]'::jsonb;
 end if;
 if p_scope='regular' then
  select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into result from (
   select 'srp:'||s.id::text offer_id,s.id::text memo_id,s.barcode,
    coalesce(nullif(pm.description,''),s.model_description) description,
    coalesce(pm.brand,'') brand,coalesce(pm.category,'') category,
    'Regular SRP' campaign,'' valid_from,'' valid_to,s.source_file,0 source_page,
    s.srp display_srp,s.srp tag_price,false price_conflict,null::text approval_id,null::numeric advertised_price,
    'srp' source_kind,'' offer_terms
   from public.product_srp s
   left join lateral (select description,brand,category from public.product_master p
    where public.ptg_srp_barcode_key(p.barcode)=public.ptg_srp_barcode_key(s.barcode)
    order by (p.barcode=s.barcode) desc,p.updated_at desc limit 1) pm on true
   where public.ptg_srp_barcode_key(s.barcode)=public.ptg_srp_barcode_key(p_barcode)
     and s.srp>0 and nullif(btrim(s.source_file),'') is not null
   order by s.import_date desc,s.id limit 1
  ) r;
  return result;
 end if;
 result:='[]'::jsonb;
 if p_scope in ('active','all') then
  first_page:=public.ptg_ordered_product_search_secure(p_barcode,branch_id_value,false,1,null,false,null,false,false);
  if coalesce((first_page->>'total')::integer,0)>100 then
   raise exception using errcode='22023',message='Too many PTG matches; use the full product barcode.';
  end if;
  with pages as (
   select first_page as payload union all
   select public.ptg_ordered_product_search_secure(p_barcode,branch_id_value,false,n,null,false,null,false,false)
   from generate_series(2,ceil(coalesce((first_page->>'total')::numeric,0)/5)::integer) n
  ), raw as (
   select item from pages cross join lateral jsonb_array_elements(payload->'products') item
  ), unpacked as (
   select item as v from raw union all
   select item->'unit_only_offer' from raw where jsonb_typeof(item->'unit_only_offer')='object'
  ), valid as (
   select distinct on (v->>'id') v from unpacked
   where public.ptg_srp_barcode_key(v->>'barcode')=public.ptg_srp_barcode_key(p_barcode)
    and jsonb_typeof(v->'price_memos')='object' and nullif(v->>'id','') is not null
    and coalesce(v->>'campaign','')<>'SUBDEALER'
    and coalesce(v->'price_memos'->>'memo_id','') !~* '^SUB[0-9]'
    and coalesce(v->>'source_file','') !~* '^SUB[0-9]'
    and not coalesce((v->>'early_print_only')::boolean,false)
    and (now() at time zone 'Asia/Manila')::date between (v->>'selling_starts_on')::date and (v->>'selling_ends_on')::date
    and coalesce((v->>'tag_this')::numeric,0)>0
    and coalesce((v->>'eligible_for_price_tag')::boolean,false)
    and nullif(v->>'source_file','') is not null
   order by v->>'id'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
   'offer_id','legacy:'||(v->>'id'),'memo_id',v->>'memo_id','barcode',v->>'barcode',
   'description',coalesce(v->>'description',v->>'model'),'product_description',v->>'description',
   'brand',v->>'brand','category',v->>'category','campaign',coalesce(nullif(v->>'campaign',''),'Special Offer'),
   'valid_from',v->>'selling_starts_on','valid_to',v->>'selling_ends_on','source_file',v->>'source_file','source_page',0,
   'tag_price',(v->>'tag_this')::numeric,'memo_srp',(v->>'srp')::numeric,'display_srp',(v->>'srp')::numeric,
   'price_conflict',(select count(*) from valid)>1,'approval_id',null,'advertised_price',null,'source_kind','legacy','offer_terms',coalesce(v->>'remarks','')
  )),'[]'::jsonb) into result from valid;
 end if;
 if p_scope in ('upcoming','expired','all') then
  select result||coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into result from (
   select 'legacy:'||mp.id::text offer_id,mp.memo_id::text memo_id,mp.barcode,mp.model description,
    mp.brand,mp.category,coalesce(nullif(c.campaign,''),'Special Offer') campaign,
    public.ptg_period_start(pm.period)::text valid_from,public.ptg_period_end(pm.period)::text valid_to,
    mp.source_file,0 source_page,mp.tag_this tag_price,mp.srp memo_srp,mp.srp display_srp,
    true price_conflict,null::text approval_id,null::numeric advertised_price,'legacy' source_kind,coalesce(mp.remarks,'') offer_terms
   from public.memo_products mp join public.price_memos pm on pm.id=mp.memo_id
   left join public.ptg_memo_campaigns c on c.memo_number=pm.memo_id and pm.branch_id is null
   where public.ptg_srp_barcode_key(mp.barcode)=public.ptg_srp_barcode_key(p_barcode)
    and (pm.branch_id is null or pm.branch_id=branch_id_value)
    and c.campaign is distinct from 'SUBDEALER' and pm.memo_id !~* '^SUB[0-9]' and mp.source_file !~* '^SUB[0-9]'
    and mp.eligible_for_price_tag and mp.tag_this>0 and nullif(btrim(mp.source_file),'') is not null
    and ((p_scope in ('upcoming','all') and public.ptg_period_start(pm.period)>(now() at time zone 'Asia/Manila')::date)
     or (p_scope in ('expired','all') and public.ptg_period_end(pm.period)<(now() at time zone 'Asia/Manila')::date))
   order by pm.imported_at desc,mp.id limit 100
  ) r;
 end if;
 return result;
end;
$$;
revoke all on function public.megapost_legacy_public_candidates(text,text,text) from public,anon,authenticated;
grant execute on function public.megapost_legacy_public_candidates(text,text,text) to service_role;
notify pgrst,'reload schema';
commit;

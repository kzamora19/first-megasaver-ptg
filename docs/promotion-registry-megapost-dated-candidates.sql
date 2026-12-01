-- Staging review only: apply and test before deploying the updated Edge gateway.
-- Does not replace active candidates, mutate offers, or alter any PTG sale prices.
begin;
create or replace function public.promotion_registry_megapost_dated_candidates(p_branch text,p_barcode text,p_scope text)
returns jsonb language sql stable security invoker set search_path='' as $$
 with dated as (
  select o.id,o.memo_id,o.barcode,o.valid_from,o.valid_to,
   coalesce(x.tag_price,o.tag_price) tag_price,o.memo_srp,o.source_page,
   m.source_file,m.campaign,o.description,o.brand,o.category
  from promotion_registry.offers o
  join promotion_registry.memos m on m.id=o.memo_id
  left join promotion_registry.branch_overrides x on x.offer_id=o.id and x.branch_code=p_branch
  where o.revoked_at is null and o.barcode=p_barcode
   and coalesce(x.mode,'')<>'exclude'
   and (x.mode='include' or promotion_registry.applicable(m.applicability,m.branch_codes,p_branch))
   and exists(select 1 from public.branches b where b.branch_code=p_branch and b.status='ACTIVE' and b.operational_status='ON')
   and ((p_scope in ('upcoming','all') and o.valid_from>(now() at time zone 'Asia/Manila')::date)
     or (p_scope in ('expired','all') and o.valid_to<(now() at time zone 'Asia/Manila')::date))
  order by o.valid_from desc,o.id
  limit 100
 )
 select coalesce(jsonb_agg(jsonb_build_object('offer_id',d.id,'memo_id',d.memo_id,
 'barcode',d.barcode,'description',d.description,'brand',d.brand,'category',d.category,
 'campaign',d.campaign,'valid_from',d.valid_from,'valid_to',d.valid_to,
 'tag_price',d.tag_price,'memo_srp',d.memo_srp,'display_srp',d.memo_srp,
 'source_file',d.source_file,'source_page',d.source_page,
 'price_conflict',true,'approval_id',null,'advertised_price',null)
 order by d.valid_from desc,d.id),'[]'::jsonb) from dated d;
$$;
revoke all on function public.promotion_registry_megapost_dated_candidates(text,text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_megapost_dated_candidates(text,text,text) to service_role;
notify pgrst,'reload schema';
commit;

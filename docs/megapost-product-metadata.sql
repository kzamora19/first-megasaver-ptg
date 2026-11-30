create or replace function public.promotion_registry_marketing_candidates(p_branch text,p_barcode text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('offer_id',c.offer_id,'memo_id',c.memo_id,'barcode',c.barcode,
 'description',c.description,'brand',coalesce(nullif(o.brand,''),pm.brand,''),'product_description',coalesce(nullif(pm.description,''),c.description),'category',coalesce(nullif(o.category,''),pm.category,''),'display_srp',coalesce(nullif(c.memo_srp,0),sr.srp),'srp_source',case when c.memo_srp>0 then 'memo' when sr.srp>0 then 'PTG SRP' else null end,'campaign',c.campaign,'valid_from',c.valid_from,'valid_to',c.valid_to,
 'tag_price',c.tag_price,'memo_srp',c.memo_srp,'source_file',c.source_file,'source_page',c.source_page,
 'price_conflict',c.price_conflict,'approval_id',a.id,'advertised_price',a.advertised_price)
 order by c.valid_to,c.offer_id),'[]'::jsonb)
 from public.promotion_registry_active_candidates(p_branch,p_barcode) c
 join promotion_registry.offers o on o.id=c.offer_id
 left join lateral (select brand,description,category from public.product_master where barcode=c.barcode order by imported_at desc nulls last,id desc limit 1) pm on true
 left join lateral (select srp from public.product_srp where barcode=c.barcode and srp>0 order by import_date desc nulls last,id desc limit 1) sr on true
 left join promotion_registry.marketing_approvals a on a.offer_id=c.offer_id and a.branch_code=p_branch
 and a.revoked_at is null and not c.price_conflict and a.candidate_snapshot=to_jsonb(c)
$$;

notify pgrst,'reload schema';
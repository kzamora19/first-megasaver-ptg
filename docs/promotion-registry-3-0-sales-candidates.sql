-- Safe sales metadata projection: no cash or private installment amounts.
-- Only the verified Sales Tracker bridge calls this service-only RPC.
create function public.promotion_registry_sales_candidates(p_branch text,p_barcode text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
 'offer_id',c.offer_id,'memo_id',c.memo_id,'barcode',c.barcode,'description',c.description,
 'valid_from',c.valid_from,'valid_to',c.valid_to,'tag_price',c.tag_price,'campaign',c.campaign,
 'source_file',c.source_file,'source_page',c.source_page,'price_conflict',c.price_conflict,
 'source_digest',m.file_digest,'restrictions',c.restrictions,'source_excerpt',c.source_excerpt)
 order by c.valid_to,c.offer_id),'[]'::jsonb)
 from public.promotion_registry_active_candidates(p_branch,p_barcode) c
 join promotion_registry.memos m on m.id=c.memo_id
$$;
revoke all on function public.promotion_registry_sales_candidates(text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_sales_candidates(text,text) to service_role;
notify pgrst,'reload schema';
-- Administrative inspection and reconciliation; never change legacy prices.
create function public.promotion_registry_admin_offers(p_actor uuid,p_barcode text,p_branch text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_result jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 if length(btrim(coalesce(p_barcode,''))) not between 1 and 80 or not exists(select 1 from public.branches where branch_code=p_branch) then
   raise exception using errcode='22023',message='Valid exact barcode and branch required';
 end if;
 select coalesce(jsonb_agg(to_jsonb(q) order by q.valid_from desc,q.offer_id),'[]'::jsonb) into v_result
 from (select o.id as offer_id,m.id as memo_id,m.memo_number,m.source_file,m.campaign,m.applicability,m.branch_codes,o.barcode,o.description,o.source_page,o.valid_from,o.valid_to,o.tag_price,o.cash_price,o.revoked_at,
   promotion_registry.applicable(m.applicability,m.branch_codes,p_branch) as base_applicable,
   to_jsonb(x) as branch_override
 from promotion_registry.offers o join promotion_registry.memos m on m.id=o.memo_id
 left join promotion_registry.branch_overrides x on x.offer_id=o.id and x.branch_code=p_branch
 where o.barcode=p_barcode order by o.valid_from desc,o.id limit 101) q;
 return jsonb_build_object('offers',v_result,'branch_code',p_branch);
end;$$;
revoke all on function public.promotion_registry_admin_offers(uuid,text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_admin_offers(uuid,text,text) to service_role;
-- Compare actual legacy PDF memo headers, not multiplied destination counts.
create function public.promotion_registry_reconciliation(p_actor uuid,p_offset int default 0)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_result jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 if p_offset is null or p_offset not between 0 and 50000 then raise exception using errcode='22023',message='Invalid offset'; end if;
 with legacy as (
 select m.id,m.memo_id,m.source_file,m.period,m.product_count,c.campaign,
 (select count(*) from public.memo_products p where p.memo_id=m.id) as actual_rows
 from public.price_memos m left join public.ptg_memo_campaigns c on c.memo_number=m.memo_id
 where m.memo_id ~ '^PDF-[0-9a-f]{64}$'
 order by m.memo_id,m.id offset p_offset limit 51
 ), comparison as (
 select l.*,r.id registry_memo_id,r.campaign registry_campaign,
 (select count(*) from promotion_registry.offers o where o.memo_id=r.id and o.revoked_at is null) registry_rows,
 case when r.id is null then 'SOURCE PDF REQUIRED' else 'COMPARE SOURCE ROWS' end status
 from legacy l left join promotion_registry.memos r on r.file_digest=substring(l.memo_id from 5)
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(comparison) order by memo_id,id),'[]'::jsonb)) into v_result from comparison;
 return v_result;
end;$$;
revoke all on function public.promotion_registry_reconciliation(uuid,int) from public,anon,authenticated;
grant execute on function public.promotion_registry_reconciliation(uuid,int) to service_role;
notify pgrst,'reload schema';
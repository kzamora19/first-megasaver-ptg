-- Administrative inspection and reconciliation; never change legacy prices.
create or replace function public.promotion_registry_admin_offers(p_actor uuid,p_barcode text,p_branch text)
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
   to_jsonb(x) as branch_override,
   case when a.id is not null then jsonb_build_object('id',a.id,'advertised_price',a.advertised_price,'approved_at',a.approved_at,'evidence',a.evidence,'current',exists(select 1 from public.promotion_registry_active_candidates(p_branch,p_barcode) c where c.offer_id=o.id and not c.price_conflict and a.candidate_snapshot=to_jsonb(c))) else null end as marketing_approval
 from promotion_registry.offers o join promotion_registry.memos m on m.id=o.memo_id
 left join promotion_registry.branch_overrides x on x.offer_id=o.id and x.branch_code=p_branch
 left join promotion_registry.marketing_approvals a on a.offer_id=o.id and a.branch_code=p_branch and a.revoked_at is null
 where o.barcode=p_barcode order by o.valid_from desc,o.id limit 101) q;
 return jsonb_build_object('offers',v_result,'branch_code',p_branch);
end;$$;
revoke all on function public.promotion_registry_admin_offers(uuid,text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_admin_offers(uuid,text,text) to service_role;

notify pgrst,'reload schema';
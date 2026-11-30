-- Restricted rollout: no cash-only, installment, override or unverified source sale authorization.
create function public.promotion_registry_authorize_sale_v2(p_ticket uuid,p_actor uuid,p_branch text,p_offer uuid,p_barcode text,p_sold_on date,p_payment_mode text,p_payment_profile text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_offer promotion_registry.offers%rowtype; v_memo promotion_registry.memos%rowtype;
 v_candidate record; v_saved promotion_registry.sale_authorizations%rowtype;
begin
 if lower(btrim(coalesce(p_payment_mode,'')))<>'credit card' or p_payment_profile is distinct from 'card_straight_tag_this_v1' then
  raise exception using errcode='22023',message='Explicit straight credit card Tag This confirmation required';
 end if;
 if p_ticket is null or p_actor is null or p_offer is null or p_sold_on is distinct from (now() at time zone 'Asia/Manila')::date
   or length(btrim(coalesce(p_barcode,''))) not between 1 and 80 then
  raise exception using errcode='22023',message='A current Manila-date sale and verified source identity are required';
 end if;
 -- Serialize with revocation and branch override for this offer.
 select * into v_offer from promotion_registry.offers where id=p_offer for update;
 if not found or v_offer.barcode is distinct from p_barcode then
  raise exception using errcode='22023',message='Exact source offer unavailable';
 end if;
 select * into strict v_memo from promotion_registry.memos where id=v_offer.memo_id;
 select * into v_saved from promotion_registry.sale_authorizations where id=p_ticket;
 if found then
  if (v_saved.offer_id,v_saved.sales_actor,v_saved.branch_code,v_saved.sold_on)
    is distinct from (p_offer,p_actor,p_branch,p_sold_on) or v_saved.expires_at<=now() or v_saved.candidate_snapshot->>'payment_profile' is distinct from p_payment_profile or v_saved.candidate_snapshot->>'payment_mode' is distinct from 'Credit Card' then
   raise exception using errcode='22023',message='Authorization identity differs or has expired';
  end if;
 else
  select * into v_candidate from public.promotion_registry_active_candidates(p_branch,p_barcode) c
   where c.offer_id=p_offer and not c.price_conflict;
  if not found or v_candidate.tag_price is null or v_candidate.tag_price<=0 then
   raise exception using errcode='22023',message='No unambiguous current Tag This offer';
  end if;
  -- Only the existing independently verified, unchanged standard Payday profile
  -- has a proven printed CARD/DEFERRED/CASH TERM/H.C. Tag This column.
  -- Card straight is NOT a 0% installment plan. No cash-only amount is substituted.
  if public.promotion_registry_ptg_product(p_branch,p_offer)->>'registry_payment_profile' is distinct from 'verified_payday_tag_this_v1' then
   raise exception using errcode='22023',message='Source payment terms are not eligible for this straight-card pilot';
  end if;
  insert into promotion_registry.sale_authorizations(id,offer_id,sales_actor,branch_code,sold_on,candidate_snapshot,source_digest,expires_at)
   values(p_ticket,p_offer,p_actor,p_branch,p_sold_on,to_jsonb(v_candidate)||jsonb_build_object('payment_mode','Credit Card','payment_profile',p_payment_profile),v_memo.file_digest,now()+interval '2 minutes')
   returning * into v_saved;
 end if;
 return jsonb_build_object('ticket_id',v_saved.id,'actor_id',v_saved.sales_actor,'branch_code',v_saved.branch_code,
   'sold_on',v_saved.sold_on,'issued_at',v_saved.issued_at,'expires_at',v_saved.expires_at,'source_digest',v_saved.source_digest,
   'candidate',v_saved.candidate_snapshot);
end;$$;

revoke all on function public.promotion_registry_authorize_sale_v2(uuid,uuid,text,uuid,text,date,text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_authorize_sale_v2(uuid,uuid,text,uuid,text,date,text,text) to service_role;
notify pgrst,'reload schema';

-- Safe sales metadata projection: no cash or private installment amounts.
-- Only the verified Sales Tracker bridge calls this service-only RPC.
create or replace function public.promotion_registry_sales_candidates(p_branch text,p_barcode text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
 'offer_id',c.offer_id,'memo_id',c.memo_id,'barcode',c.barcode,'description',c.description,
 'valid_from',c.valid_from,'valid_to',c.valid_to,'tag_price',c.tag_price,'campaign',c.campaign,
 'source_file',c.source_file,'source_page',c.source_page,'price_conflict',c.price_conflict,
 'source_digest',m.file_digest,'restrictions',c.restrictions,'source_excerpt',c.source_excerpt,
 'payment_profile',case when public.promotion_registry_ptg_product(p_branch,c.offer_id)->>'registry_payment_profile'='verified_payday_tag_this_v1' then 'card_straight_tag_this_v1' else null end)
 order by c.valid_to,c.offer_id),'[]'::jsonb)
 from public.promotion_registry_active_candidates(p_branch,p_barcode) c
 join promotion_registry.memos m on m.id=c.memo_id
$$;
revoke all on function public.promotion_registry_sales_candidates(text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_sales_candidates(text,text) to service_role;
notify pgrst,'reload schema';
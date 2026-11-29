create or replace function public.promotion_registry_authorize_sale(p_ticket uuid,p_actor uuid,p_branch text,p_offer uuid,p_barcode text,p_sold_on date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_offer promotion_registry.offers%rowtype; v_memo promotion_registry.memos%rowtype;
 v_candidate record; v_saved promotion_registry.sale_authorizations%rowtype;
begin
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
    is distinct from (p_offer,p_actor,p_branch,p_sold_on) or v_saved.expires_at<=now() then
   raise exception using errcode='22023',message='Authorization identity differs or has expired';
  end if;
 else
  select * into v_candidate from public.promotion_registry_active_candidates(p_branch,p_barcode) c
   where c.offer_id=p_offer and not c.price_conflict;
  if not found or v_candidate.tag_price is null or v_candidate.tag_price<=0 then
   raise exception using errcode='22023',message='No unambiguous current Tag This offer';
  end if;
  if btrim(coalesce(v_candidate.restrictions,''))<>'' then
   raise exception using errcode='22023',message='Source restrictions require explicit payment and fulfillment rule support before central sale authorization';
  end if;
  insert into promotion_registry.sale_authorizations(id,offer_id,sales_actor,branch_code,sold_on,candidate_snapshot,source_digest,expires_at)
   values(p_ticket,p_offer,p_actor,p_branch,p_sold_on,to_jsonb(v_candidate),v_memo.file_digest,now()+interval '2 minutes')
   returning * into v_saved;
 end if;
 return jsonb_build_object('ticket_id',v_saved.id,'actor_id',v_saved.sales_actor,'branch_code',v_saved.branch_code,
   'sold_on',v_saved.sold_on,'issued_at',v_saved.issued_at,'expires_at',v_saved.expires_at,'source_digest',v_saved.source_digest,
   'candidate',v_saved.candidate_snapshot);
end;$$;

notify pgrst,'reload schema';

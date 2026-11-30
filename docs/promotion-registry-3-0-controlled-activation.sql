-- Restricted rollout: no cash-only, installment, override or unverified source sale authorization.
create or replace function public.promotion_registry_authorize_sale_v2(p_ticket uuid,p_actor uuid,p_branch text,p_offer uuid,p_barcode text,p_sold_on date,p_payment_mode text,p_payment_profile text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_offer promotion_registry.offers%rowtype; v_memo promotion_registry.memos%rowtype;
 v_candidate record; v_saved promotion_registry.sale_authorizations%rowtype;
begin
 if not public.promotion_registry_release_enabled('sales_write') or p_branch is distinct from 'STG' then
  raise exception using errcode='22023',message='Central sales pilot is enabled only for Santiago';
 end if;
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
    is distinct from (p_offer,p_actor,p_branch,p_sold_on) or v_saved.expires_at<=clock_timestamp() or v_saved.candidate_snapshot->>'payment_profile' is distinct from p_payment_profile or v_saved.candidate_snapshot->>'payment_mode' is distinct from 'Credit Card' then
   raise exception using errcode='22023',message='Authorization identity differs or has expired';
  end if;
  select * into v_candidate from public.promotion_registry_active_candidates(p_branch,p_barcode) c where c.offer_id=p_offer and not c.price_conflict;
  if not found or to_jsonb(v_candidate)||jsonb_build_object('payment_mode','Credit Card','payment_profile',p_payment_profile) is distinct from v_saved.candidate_snapshot then
   raise exception using errcode='22023',message='Source changed since authorization';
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
   values(p_ticket,p_offer,p_actor,p_branch,p_sold_on,to_jsonb(v_candidate)||jsonb_build_object('payment_mode','Credit Card','payment_profile',p_payment_profile),v_memo.file_digest,clock_timestamp()+interval '2 minutes')
   returning * into v_saved;
 end if;
 return jsonb_build_object('ticket_id',v_saved.id,'actor_id',v_saved.sales_actor,'branch_code',v_saved.branch_code,
   'sold_on',v_saved.sold_on,'issued_at',v_saved.issued_at,'expires_at',v_saved.expires_at,'source_digest',v_saved.source_digest,
   'candidate',v_saved.candidate_snapshot);
end;$$;

revoke all on function public.promotion_registry_authorize_sale_v2(uuid,uuid,text,uuid,text,date,text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_authorize_sale_v2(uuid,uuid,text,uuid,text,date,text,text) to service_role;
notify pgrst,'reload schema';


-- Protect the reserved source terms while a ticket can still be redeemed.
create function promotion_registry.guard_active_sale_override() returns trigger
language plpgsql security invoker set search_path='' as $$
declare o uuid; b text;
begin
 if tg_op='DELETE' then o:=old.offer_id;b:=old.branch_code;else o:=new.offer_id;b:=new.branch_code;end if;
 if exists(select 1 from promotion_registry.sale_authorizations a where a.offer_id=o and a.branch_code=b and a.expires_at>clock_timestamp()) then
  raise exception using errcode='22023',message='An active sale ticket reserves this source; wait until expiration before changing branch terms';
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end;$$;
revoke all on function promotion_registry.guard_active_sale_override() from public,anon,authenticated;
create trigger registry_active_sale_override_guard before insert or update or delete on promotion_registry.branch_overrides for each row execute function promotion_registry.guard_active_sale_override();
revoke execute on function public.promotion_registry_authorize_sale(uuid,uuid,text,uuid,text,date) from service_role;
notify pgrst,'reload schema';

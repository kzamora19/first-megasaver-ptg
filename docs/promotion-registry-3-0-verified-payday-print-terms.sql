-- Explicit verified Payday payment profile. Only independent source-proof
-- receipts with no row-specific remarks and unchanged amounts qualify.
-- Never reinterpret cash-only price as Tag This, or approve a sale.
alter function public.promotion_registry_ptg_product(text,uuid) set schema promotion_registry;
create function public.promotion_registry_ptg_product(p_branch text,p_offer uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb; o promotion_registry.offers%rowtype; c record; n int;
begin
 result:=promotion_registry.promotion_registry_ptg_product(p_branch,p_offer);
 if result is null then return null;end if;
 if result->>'registry_block_reason' is distinct from 'Printed restrictions require format-specific review before central printing' then return result;end if;
 select s.* into o from promotion_registry.offers s join promotion_registry.legacy_migration_receipts r on r.memo_id=s.memo_id
 where s.id=p_offer and r.proof_kind='payday'
 and s.restrictions='Printed headings: MAX DISCOUNT / CASH PAYMENT ONLY; CARD / DEFERRED / CASH TERM / H.C / TAG THIS; 6/9/12/18/24 Months 0% / H.C / CARD INSTALLMENT. Review payment and fulfillment eligibility before use.';
 if not found then return result;end if;
 select * into c from public.promotion_registry_active_candidates(p_branch,o.barcode) where offer_id=o.id and not price_conflict;
 if not found or c.tag_price is distinct from o.tag_price or c.cash_price is distinct from o.cash_price or c.memo_srp is distinct from o.memo_srp
 or c.installments is distinct from o.installments or c.restrictions is distinct from o.restrictions
 or o.tag_price>o.memo_srp or o.cash_price is null or o.cash_price<=0 or length(o.description)>90 then return result;end if;
 select count(distinct (t->>'months')::int) into n from jsonb_array_elements(o.installments) t
 where (t->>'months')::int in (6,9,12,18,24) and t->>'basis'='total' and (t->>'amount')::numeric between .01 and 9999999999.99;
 if n<>5 or jsonb_array_length(o.installments)<>5 then return result;end if;
 return result||jsonb_build_object('eligible_for_price_tag',true,'price_tag_status','ELIGIBLE','registry_block_reason',null,
  'registry_payment_profile','verified_payday_tag_this_v1');
end;$$;
revoke all on function public.promotion_registry_ptg_product(text,uuid) from public,anon,authenticated;
grant execute on function public.promotion_registry_ptg_product(text,uuid) to service_role;
notify pgrst,'reload schema';

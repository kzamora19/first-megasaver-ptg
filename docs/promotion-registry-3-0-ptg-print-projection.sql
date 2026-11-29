-- Staging PTG print projection. No legacy price writes or automatic precedence change.
create function public.promotion_registry_ptg_product(p_branch text,p_offer uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare source promotion_registry.offers%rowtype; candidate record; v_terms jsonb:='{}'; term jsonb; months int; total numeric; reason text;
begin
 select * into source from promotion_registry.offers where id=p_offer;
 if not found then return null; end if;
 select * into candidate from public.promotion_registry_active_candidates(p_branch,source.barcode) c where c.offer_id=p_offer;
 if not found then return null; end if;
 if candidate.price_conflict then reason:='Competing effective offers need review';
 elsif candidate.tag_price is null or candidate.tag_price<=0 then reason:='No verified Tag This amount';
 elsif candidate.memo_srp is null or candidate.memo_srp<=0 then reason:='Source SRP required for the central print pilot';
 elsif length(candidate.description)>240 then reason:='Description exceeds the existing price-tag layout limit';
 elsif btrim(candidate.restrictions)<>'' then reason:='Printed restrictions require format-specific review before central printing';
 end if;
 for term in select value from jsonb_array_elements(candidate.installments) loop
  months:=(term->>'months')::int;
  total:=case when term->>'basis'='monthly' then (term->>'amount')::numeric*months else (term->>'amount')::numeric end;
  if months not in (6,9,12,18,24) or v_terms ? ('months_'||months) or total>9999999999.99 then
   reason:=coalesce(reason,'Unsupported or repeated printed installment terms');
  else v_terms:=v_terms||jsonb_build_object('months_'||months,total); end if;
 end loop;
 return jsonb_build_object('id',source.id,'registry_offer_id',source.id,'memo_id',source.memo_id,'barcode',source.barcode,'brand',source.brand,
  'category',source.category,'model',source.description,'description',source.description,'sub_category','','srp',candidate.memo_srp,
  'tag_this',candidate.tag_price,'cash_payment',candidate.cash_price,'months_6',0,'months_9',0,'months_12',0,'months_18',0,'months_24',0,
  'remarks',candidate.restrictions,'source_file',candidate.source_file,'campaign',candidate.campaign,'selling_starts_on',candidate.valid_from,'selling_ends_on',candidate.valid_to,
  'price_memos',jsonb_build_object('memo_id',source.memo_id::text,'period',candidate.valid_from::text||' to '||candidate.valid_to::text,'memo_type','MEMO_LIST','source_file',candidate.source_file),
  'registry_source_page',candidate.source_page,'eligible_for_price_tag',reason is null,'price_tag_status',case when reason is null then 'ELIGIBLE' else 'NEEDS REVIEW' end,
  'registry_block_reason',reason)||v_terms;
end;$$;
revoke all on function public.promotion_registry_ptg_product(text,uuid) from public,anon,authenticated;
grant execute on function public.promotion_registry_ptg_product(text,uuid) to service_role;
notify pgrst,'reload schema';
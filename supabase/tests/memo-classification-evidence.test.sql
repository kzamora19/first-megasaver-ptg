\set ON_ERROR_STOP on
begin;
do $$declare actor uuid:='00000000-0000-4000-8000-000000000001';p jsonb;period text:=(current_date-1)::text||' to '||(current_date+1)::text;begin
 p:=jsonb_build_array(jsonb_build_object('barcode','00000111','brand','QA BRAND','category','TV','model','QA MODEL','srp',100,'tag_this',90,'cash_payment',80,'period',period));
 perform public.import_price_memo(null,'QA-EVIDENCE',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 perform public.import_price_memo(null,'QA-EVIDENCE',period,'KIOSK_MEMO_LIST','kiosk.xlsx',actor,'SKIP',p);
 perform public.import_subdealer_price_memo('SUB2026-987',period,'restricted.pdf',actor,'SKIP',jsonb_set(p,'{0,category}','"RESTRICTED"'));
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 values('00000111','QA MODEL','QA BRAND','TV','LED','qa.xlsx',now(),now());
 perform public.import_price_memo(null,'QA-CONFLICT-A',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',jsonb_set(p,'{0,barcode}','"00000222"'));
 perform public.import_price_memo(null,'QA-CONFLICT-B',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',jsonb_set(jsonb_set(p,'{0,barcode}','"00000222"'),'{0,category}','"AIRCON"'));
end $$;
set local role service_role;
do $$declare result jsonb;begin
 result:=public.ptg_memo_classification_evidence(array['00000111','00000222','00000333']);
 if result->0->>'status'<>'match' or result->0->>'brand'<>'QA BRAND' or result->0->>'category'<>'TV' or result->0->>'sub_category'<>'LED' then raise exception 'Missing exact evidence: %',result;end if;
 if result->1->>'status'<>'conflict' or result->2->>'status'<>'missing' then raise exception 'Unresolved evidence not isolated: %',result;end if;
 if result::text ~ 'tag_this|cash_payment|srp|RESTRICTED' then raise exception 'Restricted or pricing evidence leaked';end if;
end $$;
reset role;
do $$begin
 if has_function_privilege('authenticated','public.ptg_memo_classification_evidence(text[])','execute') or has_function_privilege('anon','public.ptg_memo_classification_evidence(text[])','execute') then raise exception 'Unsafe evidence permission';end if;
end $$;
rollback;

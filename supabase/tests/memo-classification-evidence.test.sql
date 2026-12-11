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

-- Test both import orders and ensure blank inventory metadata cannot undo the
-- classification. Unresolved evidence and valid existing fields stay intact.
do $regression$declare actor uuid:='00000000-0000-4000-8000-000000000001'; p jsonb; period text:=(current_date-1)::text||' to '||(current_date+1)::text; begin
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 values ('00065729','LG PARTY SPEAKER XBOOM POWER5000','','','','stock.xlsx',now(),now());
 p:=jsonb_build_array(jsonb_build_object('barcode','00065729','brand','LG','category','SPEAKER','model','POWER5000','srp',100,'tag_this',90,'cash_payment',80,'period',period));
 perform public.import_price_memo(null,'QA-POWER5000',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 if not exists(select 1 from public.product_master where barcode='00065729' and brand='LG' and category='SPEAKER' and sub_category='' and description='LG PARTY SPEAKER XBOOM POWER5000' and source_file='stock.xlsx') then raise exception 'Memo did not enrich existing product'; end if;
 update public.product_master set brand='',category='',sub_category='' where barcode='00065729';
 if not exists(select 1 from public.product_master where barcode='00065729' and brand='LG' and category='SPEAKER') then raise exception 'Blank import erased classification'; end if;
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 values ('00000222','QA CONFLICT','','','','stock.xlsx',now(),now());
 if not exists(select 1 from public.product_master where barcode='00000222' and brand='' and category='') then raise exception 'Conflicting memo evidence was applied';end if;
 p:=jsonb_set(p,'{0,barcode}','"00065730"');
 perform public.import_price_memo(null,'QA-MEMO-FIRST',period,'KIOSK_MEMO_LIST','kiosk.xlsx',actor,'SKIP',p);
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 values ('00065730','QA LATER STOCK','','','','stock.xlsx',now(),now());
 if not exists(select 1 from public.product_master where barcode='00065730' and brand='LG' and category='SPEAKER') then raise exception 'Later stock import was not enriched';end if;
 p:=jsonb_set(p,'{0,barcode}','"00065731"');
 perform public.import_price_memo(null,'QA-BACKFILL',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 values ('00065731','QA DIFFERENT','OTHER BRAND','TV','LED','stock.xlsx',now(),now());
 if public.ptg_fill_master_memo_classification(array['00065731'])<>0 then raise exception 'Existing valid classification changed';end if;
 if not exists(select 1 from public.product_master where barcode='00065731' and brand='OTHER BRAND' and category='TV' and sub_category='LED') then raise exception 'Explicit classification overwritten';end if;
end $regression$;


-- Reproduce a pre-upgrade blank row and exercise the real paginated backfill.
do $backfill$declare actor uuid:='00000000-0000-4000-8000-000000000001'; p jsonb; result jsonb; period text:=(current_date-1)::text||' to '||(current_date+1)::text;begin
 p:=jsonb_build_array(jsonb_build_object('barcode','00065732','brand','LG','category','SPEAKER','model','QA OLD PRODUCT','srp',100,'tag_this',90,'cash_payment',80,'period',period));
 perform public.import_price_memo(null,'QA-OLD-PRODUCT',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 alter table public.product_master disable trigger ptg_enrich_master_after_catalog_insert;
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 values ('00065732','QA OLD PRODUCT','','','','stock.xlsx',now(),now());
 alter table public.product_master enable trigger ptg_enrich_master_after_catalog_insert;
 result:=public.ptg_backfill_master_memo_classification('00065731',1);
 if result->>'corrected'<>'1' or result->>'next_cursor'<>'00065732' then raise exception 'Backfill failed: %',result;end if;
 if not exists(select 1 from public.product_master where barcode='00065732' and brand='LG' and category='SPEAKER') then raise exception 'Pre-upgrade product not corrected';end if;
 if has_function_privilege('authenticated','public.ptg_backfill_master_memo_classification(text,integer)','execute') or has_function_privilege('anon','public.ptg_backfill_master_memo_classification(text,integer)','execute') then raise exception 'Unsafe backfill access';end if;
end $backfill$;

rollback;

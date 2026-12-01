begin;
do $test$
declare t date:=(now() at time zone 'Asia/Manila')::date; m uuid; n uuid; h uuid; d uuid; a jsonb; f jsonb; e jsonb; r jsonb;
begin
 insert into public.price_memos(memo_id,period,source_file,product_count) values('MP-QA-RETAIL',t::text||' to '||(t+30)::text,'synthetic-retail.xlsx',2) returning id into m;
 insert into public.memo_products(memo_id,period,source_file,barcode,model,brand,category,srp,tag_this,remarks,eligible_for_price_tag,price_tag_status) values
 (m,t::text||' to '||(t+30)::text,'synthetic-retail.xlsx','99999876','QA AIRCON','QA','AIRCON',39595,24350,'FREE 10FT INSTALLATION',true,'ELIGIBLE'),
 (m,t::text||' to '||(t+30)::text,'synthetic-retail.xlsx','99999876','QA AIRCON','QA','AIRCON',39595,17565,'UNIT ONLY',true,'ELIGIBLE');
 insert into public.price_memos(memo_id,period,source_file,product_count,branch_id) values('MP-QA-FUTURE',(t+31)::text||' to '||(t+40)::text,'synthetic-future.xlsx',1,(select id from public.branches where branch_code='STG')) returning id into n;
 insert into public.memo_products(memo_id,period,source_file,barcode,model,srp,tag_this,eligible_for_price_tag) values(n,(t+31)::text||' to '||(t+40)::text,'synthetic-future.xlsx','99999876','QA AIRCON',39595,16000,true);
 insert into public.price_memos(memo_id,period,source_file,product_count) values('MP-QA-OLD',(t-30)::text||' to '||(t-1)::text,'synthetic-old.xlsx',1) returning id into h;
 insert into public.memo_products(memo_id,period,source_file,barcode,model,srp,tag_this,eligible_for_price_tag) values(h,(t-30)::text||' to '||(t-1)::text,'synthetic-old.xlsx','99999876','QA AIRCON',39595,18000,true);
 insert into public.price_memos(memo_id,period,source_file,product_count) values('SUB2026-QATEST',t::text||' to '||(t+30)::text,'SUB2026-QATEST.pdf',1) returning id into d;
 insert into public.ptg_memo_campaigns(memo_number,campaign) values('SUB2026-QATEST','SUBDEALER');
 insert into public.memo_products(memo_id,period,source_file,barcode,model,srp,tag_this,eligible_for_price_tag) values(d,t::text||' to '||(t+30)::text,'SUB2026-QATEST.pdf','99999876','QA AIRCON',39595,9999,true);
 insert into public.product_srp(barcode,model_description,srp,source_file) values('99999876','QA AIRCON',39595,'synthetic-srp.xlsx');
 a:=public.megapost_legacy_public_candidates('STG','99999876','active');
 f:=public.megapost_legacy_public_candidates('STG','99999876','upcoming');
 e:=public.megapost_legacy_public_candidates('STG','99999876','expired');
 r:=public.megapost_legacy_public_candidates('STG','99999876','regular');
 if jsonb_array_length(a)<>2 or not a @> '[{"tag_price":17565},{"tag_price":24350}]'::jsonb then raise exception 'Active offer mismatch: %; raw: %',a,public.ptg_ordered_product_search_secure('99999876',(select id from public.branches where branch_code='STG'),false,1,null,false,null,false,false)->'products'; end if;
 if jsonb_array_length(f)<>1 or not f @> '[{"tag_price":16000}]'::jsonb then raise exception 'Future offer mismatch: %',f; end if;
 if public.megapost_legacy_public_candidates('CAU','99999876','upcoming')<>'[]'::jsonb then raise exception 'Branch leak'; end if;
 if not e @> '[{"tag_price":18000}]'::jsonb then raise exception 'Expired offer mismatch: %',e; end if;
 if not r @> '[{"source_kind":"srp","tag_price":39595}]'::jsonb then raise exception 'SRP mismatch: %',r; end if;
 if a::text like '%cash_payment%' or a::text like '%9999.00%' then raise exception 'Restricted field'; end if;
end;$test$;
rollback;
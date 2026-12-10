\set ON_ERROR_STOP on
begin;
do $$
declare p jsonb; actor uuid:='00000000-0000-4000-8000-000000000001';period text:=(current_date-1)::text||' to '||(current_date+1)::text; a jsonb; b jsonb;
begin
 p:=jsonb_build_array(jsonb_build_object('barcode','00000111','brand','QA','category','TV','model','QA MODEL','srp',100,'tag_this',90,'cash_payment',80,'period',period));
 perform public.import_price_memo(null,'QA-FORMAT',period,'MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 perform public.import_price_memo(null,'QA-FORMAT',period,'KIOSK_MEMO_LIST','kiosk.xlsx',actor,'SKIP',jsonb_set(jsonb_set(p,'{0,cash_payment}','0'),'{0,tag_this}','95'));
 perform public.import_subdealer_price_memo('SUB2026-999',period,'restricted.pdf',actor,'SKIP',jsonb_set(p,'{0,tag_this}','70'));
 perform public.ptg_import_named_promotion_pdf('PDF-'||repeat('c',64),period,'shared.pdf',actor,jsonb_set(p,'{0,tag_this}','75'),'QA PROMOTION','QA-PDF');
end $$;
set local role service_role;
do $$declare a jsonb;b jsonb;legacy jsonb;begin
 a:=public.ptg_ordered_product_search_by_format('00000111',null,true,1,null,false,null,false,'MEMO_LIST');
 b:=public.ptg_ordered_product_search_by_format('00000111',null,true,1,null,false,null,false,'KIOSK_MEMO_LIST');
 legacy:=public.ptg_ordered_product_search('00000111',null,true,1,null,false,null,false);
 if (a->>'total')::int<>1 or a->'products'->0->>'tag_this'<>'90' or a->'products'->0->'price_memos'->>'memo_id'<>'QA-FORMAT' then raise exception 'Regular format filter returned incorrect price: %',a;end if;
 if (b->>'total')::int<>1 or b->'products'->0->>'tag_this'<>'95' or b->'products'->0->'price_memos'->>'memo_id'<>'QA-FORMAT~KIOSK' then raise exception 'Kiosk format filter returned incorrect price: %',b;end if;
 if (legacy->>'total')::int<>2 then raise exception 'Default search fixture expected existing ranking plus promotion';end if;
 a:=public.ptg_ordered_product_search_by_format('00000111',null,true,1,array['222'],false,null,false,'MEMO_LIST');
 if (a->>'total')::int<>0 then raise exception 'Typed view bypassed stock filter';end if;
 a:=public.ptg_ordered_product_search_by_format('00000111',null,true,1,null,false,null,false,'INVALID');
 if (a->>'total')::int<>0 then raise exception 'Invalid format returned offers';end if;
end $$;
reset role;
do $$begin
 if has_function_privilege('anon','public.ptg_ordered_product_search_by_format(text,uuid,boolean,integer,text[],boolean,text,boolean,text)','execute') or has_function_privilege('authenticated','public.ptg_ordered_product_search_by_format(text,uuid,boolean,integer,text[],boolean,text,boolean,text)','execute') then raise exception 'Public typed price RPC';end if;
end $$;
rollback;

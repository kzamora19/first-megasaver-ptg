\set ON_ERROR_STOP on
begin;
do $$
declare actor uuid:='00000000-0000-4000-8000-000000000001'; sess uuid:='00000000-0000-4000-8000-000000000011';
 p jsonb:='[{"barcode":"00000001","brand":"SYNTHETIC","category":"TV","model":"QA","srp":100,"cash_payment":80,"tag_this":90}]';
 kiosk jsonb:='[{"barcode":"00000001","brand":"SYNTHETIC","category":"TV","model":"QA","srp":100,"cash_payment":0,"tag_this":95}]';
 q jsonb; a jsonb;b jsonb; keep uuid;
begin
 a:=public.import_price_memo(null,'QA-00000001-261201-261231','2026-12-01 to 2026-12-31','MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 keep:=(a->>'memoRecordId')::uuid;
 a:=public.import_price_memo(null,'QA-00000001-261201-261231','2026-12-01 to 2026-12-31','KIOSK_MEMO_LIST','kiosk.xlsx',actor,'SKIP',kiosk,'QA KIOSK');
 if a->>'storedMemoId'<>'QA-00000001-261201-261231~KIOSK' or (a->>'skipped')::boolean then raise exception 'Kiosk collision not isolated';end if;
 if (select cash_payment from public.memo_products where memo_id=keep)<>80 then raise exception 'Regular price overwritten';end if;
 if not exists(select 1 from public.ptg_memo_campaigns where memo_number=a->>'storedMemoId' and campaign='QA KIOSK') then raise exception 'Campaign associated with wrong type';end if;
 b:=public.import_price_memo(null,'QA-00000001-261201-261231','2026-12-01 to 2026-12-31','KIOSK_MEMO_LIST','kiosk.xlsx',actor,'SKIP',kiosk);
 if not (b->>'skipped')::boolean or b->>'storedMemoId'<>a->>'storedMemoId' then raise exception 'Kiosk duplicate not recognized';end if;
 perform public.import_price_memo(null,'QA-00000002-261201-261231','2026-12-01 to 2026-12-31','KIOSK_MEMO_LIST','kiosk.xlsx',actor,'SKIP',kiosk);
 a:=public.import_price_memo(null,'QA-00000002-261201-261231','2026-12-01 to 2026-12-31','MEMO_LIST','regular.xlsx',actor,'SKIP',p);
 if a->>'storedMemoId'<>'QA-00000002-261201-261231~REGULAR' then raise exception 'Reverse collision not isolated';end if;
 a:=public.import_price_memo(null,'QA-00000001-261201-261231','2026-12-01 to 2026-12-31','KIOSK_MEMO_LIST','kiosk.xlsx',actor,'REPLACE',jsonb_set(kiosk,'{0,tag_this}','99'));
 if (select cash_payment from public.memo_products where memo_id=keep)<>80 then raise exception 'Individual replacement overwrote other type';end if;
 if (select count(*) from public.price_memos)<>4 then raise exception 'Unexpected memo count';end if;
end $$;
rollback;
select 'PASS: real memo writer preserves existing regular/kiosk identities, collision in both orders and type-safe replacement' as evidence;

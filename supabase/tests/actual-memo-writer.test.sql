\set ON_ERROR_STOP on
begin;
set local role service_role;
do $$
declare actor uuid:='00000000-0000-4000-8000-000000000001'; sess uuid:='00000000-0000-4000-8000-000000000011';
 p jsonb:='[{"barcode":"00000001","brand":"SYNTHETIC","category":"TV","model":"QA MODEL","srp":100,"cash_payment":80,"tag_this":90,"period":"2026-12-01 to 2026-12-31","source_file":"qa.pdf"}]';
 q jsonb; a jsonb;b jsonb; stored text; promo text:='PDF-'||repeat('b',64);
begin
 q:=jsonb_build_object('memo_id','SUB2026-001','period','2026-12-01 to 2026-12-31','source_file','qa.pdf','memo_type','MEMO_LIST','duplicate_action','SKIP','products',p);
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'subdealer',q);
 b:=public.ptg_reviewed_memo_receipt(actor,sess,'subdealer',q);
 if a->>'receiptId' is distinct from b->>'receiptId' or (b->>'recovered')::boolean is distinct from true or (a->'summary'->>'totalProducts')::int<>1 then raise exception 'Actual Subdealer receipt mismatch';end if;
 -- Same printed number, different effective month must remain a separate record.
 q:=q||jsonb_build_object('period','2027-01-01 to 2027-01-31','products',jsonb_set(p,'{0,period}','"2027-01-01 to 2027-01-31"'));
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'subdealer',q);
 stored:=a->'summary'->>'storedMemoId';
 if stored is distinct from 'SUB2026-20270101-001' then raise exception 'Effective-date Subdealer storage identity missing: %',stored;end if;
 if (select count(*) from public.price_memos where memo_id in ('SUB2026-001',stored))<>2 then raise exception 'Different effective date discarded earlier memo';end if;
 if (select count(*) from public.ptg_memo_campaigns where memo_number in ('SUB2026-001',stored) and campaign='SUBDEALER')<>2 then raise exception 'Restricted campaign missing';end if;
 q:=jsonb_build_object('memo_id',promo,'period','2026-12-01 to 2026-12-31','source_file','qa.pdf','memo_type','MEMO_LIST','duplicate_action','SKIP','products',p,'campaign','QA CAMPAIGN','printed_memo_number','QA PRINTED');
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'promotion',q); b:=public.ptg_reviewed_memo_receipt(actor,sess,'promotion',q);
 if (a->'summary'->>'addedProducts')::int<>1 or a->>'receiptId' is distinct from b->>'receiptId' or (b->>'recovered')::boolean is distinct from true then raise exception 'Actual promotion receipt mismatch';end if;
 -- A changed reviewed payload is not a replay; append only, preserve prior offer.
 q:=jsonb_set(q,'{products,0,tag_this}','95');
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'promotion',q);
 if (a->'summary'->>'addedProducts')::int<>1 or (a->'summary'->>'totalProducts')::int<>2 then raise exception 'Distinct promotion offer not appended';end if;
 if (select count(*) from public.memo_products p join public.price_memos m on m.id=p.memo_id where m.memo_id=promo and p.tag_this in (90,95))<>2 then raise exception 'Original promotion offer was changed';end if;
 begin
  perform public.ptg_reviewed_memo_receipt(actor,sess,'promotion',jsonb_set(q,'{campaign}','"OTHER CAMPAIGN"'));
  raise exception 'Conflicting promotion name accepted';
 exception when invalid_parameter_value then null;end;
 if (select campaign from public.ptg_memo_campaigns where memo_number=promo) is distinct from 'QA CAMPAIGN' then raise exception 'Campaign overwritten';end if;
end $$;
reset role;
do $$begin
 if (select count(*) from public.security_audit_logs where target_identifier in ('SUB2026-001','PDF-'||repeat('b',64)))<>4 then raise exception 'Receipt recovery created duplicate audit events';end if;
 if not exists(select 1 from public.security_audit_logs where target_identifier='SUB2026-001' and metadata->>'stored_memo_id'='SUB2026-20270101-001') then raise exception 'Stored identity absent in audit';end if;
end $$;
rollback;
select 'PASS actual Subdealer and promotion writer integration, effective dates, append-only offers, campaign and receipt replay' as evidence;

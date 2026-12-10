\set ON_ERROR_STOP on
do $$begin
 if has_function_privilege('authenticated','public.ptg_reviewed_memo_receipt(uuid,uuid,text,jsonb)','execute') or has_table_privilege('anon','ptg_recovery_private.memo_receipts','select') then raise exception 'Unsafe memo receipt access';end if;
end $$;
set role service_role;
do $$begin
 if (public.ptg_reviewed_memo_capability()->>'typed_identity')::boolean then raise exception 'Typed capability falsely available';end if;
 begin
  perform public.ptg_reviewed_memo_receipt('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','regular','{"memo_id":"QA-BLOCKED","period":"2026-01-01 to 2026-01-31","source_file":"qa.xlsx","memo_type":"MEMO_LIST","duplicate_action":"SKIP","products":[{"barcode":"00000001"}]}');
  raise exception 'Unsafe regular memo accepted without type capability';
 exception when object_not_in_prerequisite_state then null;
 end;
end $$;
reset role;
-- Isolated stub marker for contract test only. Actual writer and marker are
-- installed and tested together in memo-type-identity.test.sql.
create function public.ptg_memo_type_identity_capability() returns boolean language sql as $$select true$$;
set role service_role;
do $$
declare actor uuid:='00000000-0000-4000-8000-000000000001';sess uuid:='00000000-0000-4000-8000-000000000011';
 q jsonb:='{"memo_id":"QA-001","period":"2026-01-01 to 2026-01-31","source_file":"qa.xlsx","memo_type":"MEMO_LIST","duplicate_action":"SKIP","products":[{"barcode":"00000001"}]}'; a jsonb;b jsonb;
begin
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'regular',q);b:=public.ptg_reviewed_memo_receipt(actor,sess,'regular',q);
 if a->>'receiptId' is distinct from b->>'receiptId' or (b->>'recovered')::boolean is distinct from true or a->'summary' is distinct from b->'summary' then raise exception 'Memo receipt replay failed';end if;
 b:=public.ptg_reviewed_memo_receipt(actor,sess,'regular',jsonb_set(q,'{source_file}','"renamed.xlsx"'));
 if (b->'summary'->>'skipped')::boolean is distinct from true then raise exception 'Existing memo was not skipped';end if;
 begin perform public.ptg_reviewed_memo_receipt(actor,sess,'regular',jsonb_set(q,'{duplicate_action}','"REPLACE"'));raise exception 'Replacement accepted';exception when invalid_parameter_value then null;end;
 q:=jsonb_set(jsonb_set(q,'{memo_id}','"SUBCON-1"'),'{source_file}','"sub.pdf"');
 begin perform public.ptg_reviewed_memo_receipt(actor,sess,'regular',q);raise exception 'Restricted memo entered shared route';exception when invalid_parameter_value then null;end;
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'subdealer',q);b:=public.ptg_reviewed_memo_receipt(actor,sess,'subdealer',q);
 if a->>'receiptId' is distinct from b->>'receiptId' then raise exception 'Subdealer replay failed';end if;
 q:=jsonb_set(q,'{memo_id}',to_jsonb('PDF-'||repeat('a',64)));
 a:=public.ptg_reviewed_memo_receipt(actor,sess,'promotion',q);b:=public.ptg_reviewed_memo_receipt(actor,sess,'promotion',q);
 if a->>'receiptId' is distinct from b->>'receiptId' or (b->'summary'->>'addedProducts')::int<>1 then raise exception 'Promotion replay failed';end if;
 begin perform public.ptg_reviewed_memo_receipt('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000022','promotion',q);raise exception 'Branch admin allowed';exception when insufficient_privilege then null;end;
end $$;
reset role;
do $$begin
 if (select count(*) from public.qa_memo_writes)<>3 or (select count(*) from ptg_recovery_private.memo_receipts)<>4 or (select count(*) from public.security_audit_logs)<>2 then raise exception 'Unexpected memo mutation or audit count';end if;
end $$;
alter table public.security_audit_logs add constraint qa_memo_audit_failure check(target_identifier<>'QA-ROLLBACK');
set role service_role;
do $$begin
 begin perform public.ptg_reviewed_memo_receipt('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','regular','{"memo_id":"QA-ROLLBACK","period":"2026-01-01 to 2026-01-31","source_file":"qa.xlsx","memo_type":"MEMO_LIST","duplicate_action":"SKIP","products":[{"barcode":"00000001"}]}');
 raise exception 'Audit failure did not abort';exception when check_violation then null;end;
 if exists(select 1 from public.qa_memo_writes where memo='QA-ROLLBACK') then raise exception 'Partial memo write persisted';end if;
end $$;
reset role;

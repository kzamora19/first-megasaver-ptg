do $$
begin
 if has_function_privilege('anon','public.ptg_reviewed_catalog_receipt(uuid,uuid,text,jsonb)','EXECUTE') or has_function_privilege('authenticated','public.ptg_reviewed_catalog_receipt(uuid,uuid,text,jsonb)','EXECUTE') then raise exception 'Unexpected public execution grant';end if;
 if has_table_privilege('authenticated','ptg_recovery_private.catalog_receipts','SELECT') then raise exception 'Unexpected receipt access';end if;
end $$;
set role service_role;
do $$
declare a jsonb; b jsonb; rows jsonb:='[{"barcode":"00000123","description":"Synthetic fixture","brand":"Demo","category":"TV","sub_category":"LED"}]'; actor uuid:='00000000-0000-4000-8000-000000000001'; sess uuid:='00000000-0000-4000-8000-000000000011';
begin
 a:=public.ptg_reviewed_catalog_receipt(actor,sess,'fixture.xlsx',rows);
 if a->>'recovered'<>'false' or a->>'products'<>'1' then raise exception 'First receipt failed';end if;
 update public.product_master set description='Newer verified description' where barcode='00000123';
 b:=public.ptg_reviewed_catalog_receipt(actor,sess,'fixture.xlsx',rows);
 if b->>'recovered'<>'true' or a->>'receiptId'<>b->>'receiptId' then raise exception 'Replay did not recover receipt';end if;
 if (select description from public.product_master where barcode='00000123')<>'Newer verified description' then raise exception 'Replay overwrote newer data';end if;
 begin
  perform public.ptg_reviewed_catalog_receipt('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000022','fixture.xlsx',rows);
  raise exception 'Branch admin unexpectedly allowed';
 exception when insufficient_privilege then null;end;
 begin
  perform public.ptg_reviewed_catalog_receipt(actor,sess,'fixture.xlsx',rows||rows);
  raise exception 'Duplicates unexpectedly allowed';
 exception when invalid_parameter_value then null;end;
end $$;
reset role;
do $$begin
 if (select count(*) from public.security_audit_logs)<>1 or (select count(*) from ptg_recovery_private.catalog_receipts)<>1 then raise exception 'Duplicate audit or receipt';end if;
end $$;
-- Inject an audit constraint failure only in this disposable fixture.
alter table public.security_audit_logs add constraint qa_reject_audit check(target_identifier<>'reject-audit.xlsx');
set role service_role;
do $$begin
 begin
  perform public.ptg_reviewed_catalog_receipt('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','reject-audit.xlsx','[{"barcode":"00000999","description":"Should roll back","brand":"Demo","category":"TV","sub_category":"LED"}]');
  raise exception 'Audit failure unexpectedly committed';
 exception when check_violation then null;end;
 if exists(select 1 from public.product_master where barcode='00000999') then raise exception 'Partial catalog mutation survived';end if;
 if (select count(*) from ptg_recovery_private.catalog_receipts)<>1 then raise exception 'Receipt survived rollback';end if;
end $$;
reset role;
update public.app_sessions set revoked_at=now();
set role service_role;
do $$begin
 begin
  perform public.ptg_reviewed_catalog_receipt('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','fixture.xlsx','[]');
  raise exception 'Revoked session unexpectedly allowed';
 exception when insufficient_privilege then null;end;
end $$;
reset role;
-- Multi-part publication: each part label is its own durable receipt; replaying a part recovers it.
update public.app_sessions set revoked_at=null;
set role service_role;
do $$
declare actor uuid:='00000000-0000-4000-8000-000000000001'; sess uuid:='00000000-0000-4000-8000-000000000011';
 p1 jsonb:='[{"barcode":"20000001","description":"Part one","brand":"Demo","category":"TV","sub_category":"LED"}]';
 p2 jsonb:='[{"barcode":"20000002","description":"Part two","brand":"Demo","category":"TV","sub_category":"LED"}]';
 a jsonb; b jsonb; c jsonb;
begin
 a:=public.ptg_reviewed_catalog_receipt(actor,sess,'catalog.xlsx · part 1 of 2',p1);
 b:=public.ptg_reviewed_catalog_receipt(actor,sess,'catalog.xlsx · part 2 of 2',p2);
 if a->>'receiptId'=b->>'receiptId' or a->>'recovered'<>'false' or b->>'recovered'<>'false' then raise exception 'Parts must commit separately';end if;
 c:=public.ptg_reviewed_catalog_receipt(actor,sess,'catalog.xlsx · part 2 of 2',p2);
 if c->>'receiptId'<>b->>'receiptId' or c->>'recovered'<>'true' then raise exception 'Part replay did not recover';end if;
end $$;
reset role;
do $$begin
 if (select count(*) from ptg_recovery_private.catalog_receipts)<>3 then raise exception 'Unexpected part receipt count';end if;
 if (select count(*) from public.security_audit_logs where target_identifier like 'catalog.xlsx · part %')<>2 then raise exception 'Part replay duplicated audit';end if;
end $$;

do $$begin
 if has_function_privilege('anon','public.ptg_catalog_receipt_capability()','EXECUTE') or has_function_privilege('authenticated','public.ptg_catalog_receipt_capability()','EXECUTE') then raise exception 'Unexpected preflight permission';end if;
end $$;
set role service_role;
do $$begin
 if public.ptg_catalog_receipt_capability() is distinct from '{"version":1,"receipt_parts":25}'::jsonb then raise exception 'Catalog preflight mismatch';end if;
end $$;
reset role;

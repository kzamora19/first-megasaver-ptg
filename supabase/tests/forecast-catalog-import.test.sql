do $$begin
 if has_function_privilege('anon','public.ptg_forecast_catalog_import(uuid,uuid,text,jsonb)','EXECUTE')
 or has_function_privilege('authenticated','public.ptg_forecast_catalog_import(uuid,uuid,text,jsonb)','EXECUTE')
 or has_table_privilege('authenticated','ptg_recovery_private.forecast_catalog_receipts','SELECT')
 then raise exception 'Unexpected public access';end if;
end $$;
set role service_role;
do $$
declare a jsonb; b jsonb;
 actor uuid:='00000000-0000-4000-8000-000000000001'; sess uuid:='00000000-0000-4000-8000-000000000011';
 rows jsonb:='[
 {"barcode":"00000123","description":"Updated description","category":"","sub_category":"","srp":140},
 {"barcode":"00000124","description":"New complete product","category":"TV","sub_category":"LED","srp":0},
 {"barcode":"00000125","description":"Existing price","category":"TV","sub_category":"LED","srp":0},
 {"barcode":"00000126","description":"Incomplete new product","category":"","sub_category":"","srp":10}
 ]';
begin
 a:=public.ptg_forecast_catalog_import(actor,sess,'fixture.xlsx',rows);
 if a->>'inserted'<>'1' or a->>'updated'<>'2' or a->>'srps'<>'2' or a->'excluded'<>'["00000126"]'::jsonb
 then raise exception 'Incorrect first result: %',a;end if;
 if not exists(select 1 from public.product_master where barcode='123' and description='Updated description' and brand='Existing brand' and category='TV' and sub_category='LED')
 then raise exception 'Existing metadata lost';end if;
 if exists(select 1 from public.product_master where barcode='00000123' or barcode='00000126')
 then raise exception 'Duplicate or incomplete master created';end if;
 if not exists(select 1 from public.product_master where barcode='00000124' and brand='' and category='TV' and sub_category='LED')
 then raise exception 'New five-field master not saved';end if;
 if not exists(select 1 from public.product_srp where public.ptg_srp_barcode_key(barcode)='123' and srp=140)
 or not exists(select 1 from public.product_srp where barcode='00000124' and srp=0)
 or not exists(select 1 from public.product_srp where barcode='00000125' and srp=100)
 then raise exception 'SRP reference rules not preserved';end if;
 update public.product_master set description='Newer value' where barcode='123';
 b:=public.ptg_forecast_catalog_import(actor,sess,'fixture.xlsx',rows);
 if b->>'recovered'<>'true' or a->>'receiptId'<>b->>'receiptId'
 or not exists(select 1 from public.product_master where barcode='123' and description='Newer value')
 then raise exception 'Replay overwrote newer data';end if;
 begin
  perform public.ptg_forecast_catalog_import('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000022','fixture.xlsx',rows);
  raise exception 'Branch admin unexpectedly allowed';
 exception when insufficient_privilege then null;end;
end $$;
reset role;
alter table public.security_audit_logs add constraint reject_forecast_audit check(target_identifier<>'rollback.xlsx');
set role service_role;
do $$begin
 begin
  perform public.ptg_forecast_catalog_import('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','rollback.xlsx',
    '[{"barcode":"00000999","description":"Rollback fixture","category":"TV","sub_category":"LED","srp":99}]');
  raise exception 'Expected audit failure';
 exception when check_violation then null;end;
 if exists(select 1 from public.product_master where barcode='00000999') or exists(select 1 from public.product_srp where barcode='00000999')
 then raise exception 'Partial forecast write survived';end if;
end $$;
reset role;
do $$begin
 if (select count(*) from public.security_audit_logs)<>1 or (select count(*) from ptg_recovery_private.forecast_catalog_receipts)<>1
 then raise exception 'Unexpected audit or receipt count';end if;
end $$;

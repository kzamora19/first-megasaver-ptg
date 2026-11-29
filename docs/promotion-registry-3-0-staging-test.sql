-- Rollback-only integration test. Run in isolated staging ONLY after both registry migrations.
-- Requires an existing staging profile and two branch codes. Never run against production.
begin;
do $test$
declare
 actor uuid; d date:=(now() at time zone 'Asia/Manila')::date;
 b1 text; b2 text; r jsonb; payload jsonb; n int; v numeric;
 digest text:=repeat('a',64); rejected boolean:=false;
 batch uuid:=gen_random_uuid(); a text:=repeat('1',64); b text:=repeat('2',64); c text:=repeat('3',64);
 offer jsonb; manifest jsonb;
begin
 select id into strict actor from public.user_profiles limit 1;
 select branch_code into strict b1 from public.branches order by branch_code limit 1;
 select branch_code into strict b2 from public.branches where branch_code<>b1 order by branch_code limit 1;
 begin
  perform public.promotion_registry_import_memo(gen_random_uuid(),digest,'TEST.pdf','','','all','{}','[]');
 exception when insufficient_privilege then rejected:=true;
 end;
 if not rejected then raise exception 'unauthorized write accepted'; end if;
 update public.user_profiles set role_key='SYSTEM_ADMIN',is_active=true,must_change_password=false,branch_id=null where id=actor;
 select jsonb_agg(jsonb_build_object('source_key',lpad(i::text,64,'0'),'barcode',lpad(i::text,8,'0'),'description','TEST PRODUCT','valid_from',d,'valid_to',d+1,'source_page',1,'source_excerpt','Synthetic test row '||i,'tag_price',199.95,'cash_price',189.75,'installments',jsonb_build_array(jsonb_build_object('months',6,'basis','monthly','amount',35.25)))) into payload from generate_series(1,67) i;
 r:=public.promotion_registry_import_memo(actor,digest,'TEST.pdf','TEST-67','TEST','all','{}',payload);
 if (r->>'added')::int<>67 then raise exception 'expected 67'; end if;
 r:=public.promotion_registry_import_memo(actor,digest,'TEST.pdf','TEST-67','TEST','all','{}',payload);
 if (r->>'added')::int<>0 or (r->>'skipped')::int<>67 then raise exception 'retry duplicated'; end if;
 select count(*),max(tag_price) into n,v from public.promotion_registry_active_candidates(b1,'00000001');
 if n<>1 or v<>199.95 then raise exception 'branch or exact price failed'; end if;
 select count(*) into n from public.promotion_registry_active_candidates(b2,'00000001');
 if n<>1 then raise exception 'global scope failed'; end if;
 if not promotion_registry.applicable('all','{}','FUTURE-TEST') or promotion_registry.applicable('specific',array[b1],b2) then raise exception 'scope failed'; end if;
 rejected:=false;
 begin
  perform public.promotion_registry_import_memo(actor,digest,'TEST.pdf','TEST-67','TEST','all','{}',jsonb_build_array((payload->0)||'{"tag_price":123.45}'::jsonb));
 exception when invalid_parameter_value then rejected:=true;
 end;
 if not rejected then raise exception 'conflicting retry accepted'; end if;
 r:=public.promotion_registry_import_memo(actor,repeat('b',64),'FUTURE.pdf','','','specific',array[b1],jsonb_build_array((payload->0)||jsonb_build_object('valid_from',d+1,'valid_to',d+2,'tag_price',299.95)));
 r:=public.promotion_registry_import_memo(actor,repeat('c',64),'EXPIRED.pdf','','','all','{}',jsonb_build_array((payload->0)||jsonb_build_object('valid_from',d-2,'valid_to',d-1,'tag_price',99.95)));
 select count(*) into n from public.promotion_registry_active_candidates(b1,'00000001');
 if n<>1 then raise exception 'future/expired leaked'; end if;
 r:=public.promotion_registry_import_memo(actor,repeat('d',64),'CONFLICT.pdf','','','specific',array[b1],jsonb_build_array((payload->0)||jsonb_build_object('tag_price',299.95)));
 select count(*) into n from public.promotion_registry_active_candidates(b1,'00000001') where price_conflict;
 if n<>2 then raise exception 'conflict not surfaced'; end if;
 select count(*) into n from public.promotion_registry_active_candidates(b2,'00000001');
 if n<>1 then raise exception 'specific scope leaked'; end if;
 if has_function_privilege('anon','public.promotion_registry_import_memo(uuid,text,text,text,text,text,text[],jsonb)','EXECUTE') or has_function_privilege('authenticated','public.promotion_registry_active_candidates(text,text)','EXECUTE') then raise exception 'client grant leaked'; end if;
 offer:=jsonb_build_object('source_key',repeat('4',64),'barcode','00000528','description','TEST ONLY','valid_from',d,'valid_to',d+1,'source_page',1,'source_excerpt','synthetic fixture','tag_price',199.95);
 manifest:=jsonb_build_array(
 jsonb_build_object('file_digest',a,'file','A.pdf','applicability','all','branch_codes','[]'::jsonb,'offers',jsonb_build_array(offer)),
 jsonb_build_object('file_digest',b,'file','B.pdf','applicability','all','branch_codes','[]'::jsonb,'offers',jsonb_build_array(offer)),
 jsonb_build_object('file_digest',c,'file','C.pdf','applicability','all','branch_codes','[]'::jsonb,'offers',jsonb_build_array(offer||'{"tag_price":199.999}'::jsonb)));
 r:=public.promotion_registry_create_batch(actor,batch,manifest);
 if (r->>'total')::int<>3 or (r->>'remaining')::int<>3 then raise exception 'create status: %',r; end if;
 r:=public.promotion_registry_create_batch(actor,batch,manifest);
 if (r->>'total')::int<>3 then raise exception 'batch retry'; end if;
 r:=public.promotion_registry_process_memo(actor,batch,a);
 if (r->>'completed')::int<>1 then raise exception 'commit status: %',r; end if;
 r:=public.promotion_registry_process_memo(actor,batch,a);
 if (r->'jobs'->0->>'attempts')::int<>1 then raise exception 'duplicate execution'; end if;
 r:=public.promotion_registry_control_batch(actor,batch,'cancel');
 r:=public.promotion_registry_process_memo(actor,batch,b);
 if (r->>'completed')::int<>1 or r->'jobs'->1->>'state'<>'cancelled' then raise exception 'cancel failed: %',r; end if;
 r:=public.promotion_registry_control_batch(actor,batch,'resume');
 r:=public.promotion_registry_process_memo(actor,batch,b);
 if (r->>'completed')::int<>2 then raise exception 'resume failed'; end if;
 r:=public.promotion_registry_process_memo(actor,batch,c);
 if (r->>'failed')::int<>1 or (r->>'completed')::int<>2 then raise exception 'failure receipt: %',r; end if;
 if exists(select 1 from promotion_registry.memos where file_digest=c) then raise exception 'failed memo partially persisted'; end if;
 r:=public.promotion_registry_control_batch(actor,batch,'resume');
 if (r->>'remaining')::int<>1 then raise exception 'retry recovery failed'; end if;
 if (select count(*) from promotion_registry.offers where memo_id in(select id from promotion_registry.memos where file_digest in (a,b,c)))<>2 then raise exception 'duplicate offers persisted'; end if;
end;
$test$;
rollback;
select (select count(*) from promotion_registry.batches) as persisted_batches,(select count(*) from promotion_registry.offers) as persisted_offers;

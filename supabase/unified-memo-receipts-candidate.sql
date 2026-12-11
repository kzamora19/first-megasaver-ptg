-- Candidate only. Install after verifying existing memo writers and before publishing the reviewed client.
-- Receipts store normalized request hashes and count summaries, never source rows.
begin;
create schema if not exists ptg_recovery_private;
revoke all on schema ptg_recovery_private from public,anon,authenticated;
grant usage on schema ptg_recovery_private to service_role;
create table if not exists ptg_recovery_private.memo_receipts(
 actor_id uuid not null, request_hash bytea not null, receipt_id uuid not null default gen_random_uuid(),
 kind text not null check(kind in ('regular','subdealer','promotion')), summary jsonb not null, committed_at timestamptz not null default now(),
 primary key(actor_id,request_hash),unique(receipt_id));
alter table ptg_recovery_private.memo_receipts enable row level security;
revoke all on ptg_recovery_private.memo_receipts from public,anon,authenticated;
grant select,insert on ptg_recovery_private.memo_receipts to service_role;

create or replace function public.ptg_reviewed_memo_capability()
returns jsonb language sql stable security invoker set search_path='' as $fn$
 select jsonb_build_object('version',1,'skip_only',true,'typed_identity',to_regprocedure('public.ptg_memo_type_identity_capability()') is not null)
$fn$;
revoke all on function public.ptg_reviewed_memo_capability() from public,anon,authenticated;
grant execute on function public.ptg_reviewed_memo_capability() to service_role;

create or replace function public.ptg_reviewed_memo_receipt(p_actor uuid,p_session uuid,p_kind text,p_request jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare h bytea; receipt ptg_recovery_private.memo_receipts%rowtype; v_result jsonb; v_summary jsonb;
 memo text; period text; source text; typ text; campaign text; printed text; products jsonb; n integer;
begin
 if not exists(select 1 from public.user_profiles u join public.app_sessions s on s.user_id=u.id
  where u.id=p_actor and s.id=p_session and u.role_key='SYSTEM_ADMIN' and u.is_active and not u.must_change_password
  and s.session_version=u.session_version and s.revoked_at is null and s.expires_at>now()
  and s.last_activity_at>=now()-case when s.remember_device then interval '7 days' else interval '30 minutes' end)
 then raise exception using errcode='42501',message='Active System Admin session required';end if;
 if p_kind is null or p_kind not in ('regular','subdealer','promotion') or jsonb_typeof(p_request) is distinct from 'object'
  or p_request->>'duplicate_action' is distinct from 'SKIP' then
  raise exception using errcode='22023',message='Reviewed imports require a supported memo and SKIP only';end if;
 memo:=btrim(p_request->>'memo_id');period:=btrim(p_request->>'period');source:=btrim(p_request->>'source_file');
 typ:=p_request->>'memo_type';campaign:=coalesce(p_request->>'campaign','');printed:=coalesce(p_request->>'printed_memo_number','');
 products:=p_request->'products';
 if coalesce(length(memo),0) not between 1 and 120 or coalesce(length(period),0) not between 1 and 120
  or coalesce(length(source),0) not between 1 and 240 or typ is null or typ not in ('MEMO_LIST','KIOSK_MEMO_LIST')
  or length(campaign)>80 or length(printed)>120 or jsonb_typeof(products) is distinct from 'array'
  then raise exception using errcode='22023',message='Invalid memo metadata';end if;
 n:=jsonb_array_length(products);
 if n not between 1 and 10000 then raise exception using errcode='22023',message='Invalid memo row count';end if;
 if (p_kind='subdealer' and (memo !~* '^SUB(CON-[0-9]+|D?20[0-9]{2}-[0-9]+)$' or source !~* '\.pdf$' or typ<>'MEMO_LIST'))
  or (p_kind<>'subdealer' and (memo ~* '^SUB(CON-|D?20[0-9]{2}-)' or upper(campaign)='SUBDEALER'))
  or (p_kind='promotion' and (memo !~ '^PDF-[0-9a-f]{64}$' or source !~* '\.pdf$' or typ<>'MEMO_LIST' or period !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} to [0-9]{4}-[0-9]{2}-[0-9]{2}$'))
  or (p_kind='regular' and memo ~* '^PDF-') then raise exception using errcode='22023',message='Memo does not match selected destination';end if;
 if p_kind='regular' and to_regprocedure('public.ptg_memo_type_identity_capability()') is null then
   raise exception using errcode='55000',message='Type-aware regular/kiosk memo writer is not installed';
 end if;
 h:=sha256(convert_to(jsonb_build_array('ptg-reviewed-memo-v1',p_kind,p_request)::text,'UTF8'));
 -- Use the same transaction lock as the existing writers. Existing duplicate and
 -- effective-date semantics remain in their original functions.
 perform pg_advisory_xact_lock(20261108,107);
 select * into receipt from ptg_recovery_private.memo_receipts where actor_id=p_actor and request_hash=h;
 if found then return jsonb_build_object('receiptId',receipt.receipt_id,'recovered',true,'summary',receipt.summary);end if;
 case p_kind
 when 'subdealer' then v_result:=public.import_subdealer_price_memo(memo,period,source,p_actor,'SKIP',products);
 when 'promotion' then v_result:=public.ptg_import_named_promotion_pdf(memo,period,source,p_actor,products,campaign,printed);
 when 'regular' then
  if campaign='' then v_result:=public.import_price_memo(null,memo,period,typ,source,p_actor,'SKIP',products);
  else v_result:=public.import_price_memo(null,memo,period,typ,source,p_actor,'SKIP',products,campaign);end if;
 end case;
 if jsonb_typeof(v_result->'skipped') is distinct from 'boolean' or jsonb_typeof(v_result->'totalProducts') is distinct from 'number'
  or (v_result->>'totalProducts')::numeric<0 or trunc((v_result->>'totalProducts')::numeric)<>(v_result->>'totalProducts')::numeric
  then raise exception 'Memo writer returned an invalid result';end if;
 if p_kind='promotion' and (jsonb_typeof(v_result->'addedProducts') is distinct from 'number'
  or (v_result->>'addedProducts')::numeric not between 0 and n
  or trunc((v_result->>'addedProducts')::numeric)<>(v_result->>'addedProducts')::numeric
  or (v_result->>'skipped')::boolean is distinct from ((v_result->>'addedProducts')::numeric=0))
  then raise exception 'Promotion writer returned an invalid result';end if;
 v_summary:=jsonb_build_object('skipped',(v_result->>'skipped')::boolean,'duplicate',coalesce((v_result->>'duplicate')::boolean,false),
 'totalProducts',(v_result->>'totalProducts')::integer);
 if p_kind='promotion' then v_summary:=v_summary||jsonb_build_object('addedProducts',(v_result->>'addedProducts')::integer);end if;
 if p_kind in ('regular','subdealer') and v_result ? 'storedMemoId' then
   v_summary:=v_summary||jsonb_build_object('storedMemoId',v_result->>'storedMemoId','printedMemoNumber',memo,'memoType',typ);
 end if;
 insert into ptg_recovery_private.memo_receipts(actor_id,request_hash,kind,summary)
 values(p_actor,h,p_kind,v_summary) returning * into receipt;
 -- Promotion writer already audits its own mutation inside this transaction.
 if p_kind<>'promotion' and not (v_summary->>'skipped')::boolean then
  insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
  values(p_actor,null,'PRICE_MEMO','IMPORT',memo,'SUCCESS','Reviewed memo committed with durable receipt.',
   jsonb_build_object('receipt_id',receipt.receipt_id,'stored_memo_id',coalesce(v_result->>'storedMemoId',memo),'printed_memo_number',memo,'source_file',source,'period',period,'memo_type',case when p_kind='subdealer' then 'SUBDEALER' else typ end,
   'total_products',(v_summary->>'totalProducts')::integer,'scope','ALL_BRANCHES'));
 end if;
 return jsonb_build_object('receiptId',receipt.receipt_id,'recovered',false,'summary',v_summary);
end $fn$;
revoke all on function public.ptg_reviewed_memo_receipt(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ptg_reviewed_memo_receipt(uuid,uuid,text,jsonb) to service_role;
commit;

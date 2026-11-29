-- Data Desk 2.1: shared promotion metadata and transactional import history.
-- Install after the existing append-only PTG PDF RPC; ordinary price memo paths are unchanged.
create or replace function public.ptg_import_named_promotion_pdf(
 p_memo_id text, p_period text, p_source_file text, p_imported_by uuid, p_products jsonb,
 p_campaign text, p_printed_memo_number text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_name text := upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g')));
  v_printed text := btrim(coalesce(p_printed_memo_number,''));
  v_existing text;
  v_result jsonb;
  v_added integer;
begin
  if length(v_name)>80 or v_name='SUBDEALER' or length(v_printed)>120 then
    raise exception using errcode='22023',message='Invalid promotion name or printed memo number';
  end if;
  if not exists(select 1 from public.user_profiles where id=p_imported_by and role_key='SYSTEM_ADMIN' and is_active and not must_change_password) then
    raise exception using errcode='42501',message='Only an active System Admin can import shared promotion PDFs';
  end if;
  perform pg_advisory_xact_lock(20261108,107);
  select campaign into v_existing from public.ptg_memo_campaigns where memo_number=p_memo_id;
  if v_name<>'' and v_existing is not null and v_existing<>v_name then
    raise exception using errcode='22023',message='This memo already has another promotion name. Use the metadata correction control.';
  end if;
  v_result:=public.ptg_import_shared_promotion_pdf(p_memo_id,p_period,p_source_file,p_imported_by,p_products);
  if v_name<>'' then
    insert into public.ptg_memo_campaigns(memo_number,campaign) values(p_memo_id,v_name) on conflict(memo_number) do nothing;
  else v_name:=coalesce(v_existing,''); end if;
  v_added:=(v_result->>'addedProducts')::integer;
  insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
    values(p_imported_by,null,'PRICE_MEMO',case when v_added=0 then 'SKIP' else 'IMPORT' end,p_memo_id,'SUCCESS',
      'Shared promotion PDF destination confirmed.',
      jsonb_build_object('import_kind','PROMOTION_PDF','source_file',p_source_file,'period',p_period,'memo_type','MEMO_LIST',
      'printed_memo_number',v_printed,'campaign',v_name,'added_products',v_added,
      'skipped_products',jsonb_array_length(p_products)-v_added,'total_products',(v_result->>'totalProducts')::integer,'scope','ALL_BRANCHES'));
  return v_result || jsonb_build_object('campaign',v_name);
end;$$;

create or replace function public.ptg_rename_pdf_promotion(p_memo_id text,p_campaign text,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_name text := upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g')));
  v_existing text;
  v_printed text;
  v_memo public.price_memos%rowtype;
begin
  if not exists(select 1 from public.user_profiles where id=p_actor and role_key='SYSTEM_ADMIN' and is_active and not must_change_password) then
    raise exception using errcode='42501',message='Only an active System Admin can correct promotion metadata';
  end if;
  if p_memo_id is null or p_memo_id !~ '^PDF-[0-9a-f]{64}$' or p_campaign is null or length(v_name)>80 or v_name='SUBDEALER' then
    raise exception using errcode='22023',message='Invalid promotion name or PDF memo identifier';
  end if;
  perform pg_advisory_xact_lock(20261108,107);
  select * into v_memo from public.price_memos where memo_id=p_memo_id and branch_id is null and source_file ilike '%.pdf';
  if not found then raise exception using errcode='22023',message='The imported PDF memo was not found'; end if;
  select campaign into v_existing from public.ptg_memo_campaigns where memo_number=p_memo_id;
  if coalesce(v_existing,'')=v_name then return jsonb_build_object('changed',false,'campaign',v_name); end if;
  if v_name='' then delete from public.ptg_memo_campaigns where memo_number=p_memo_id;
  else insert into public.ptg_memo_campaigns(memo_number,campaign) values(p_memo_id,v_name)
    on conflict(memo_number) do update set campaign=excluded.campaign; end if;
  select metadata->>'printed_memo_number' into v_printed from public.security_audit_logs
    where event_category='PRICE_MEMO' and target_identifier=p_memo_id and nullif(metadata->>'printed_memo_number','') is not null
    order by created_at desc,id desc limit 1;
  insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
    values(p_actor,null,'PRICE_MEMO','PROMOTION_RENAME',p_memo_id,'SUCCESS','Promotion name corrected without changing prices.',
      jsonb_build_object('import_kind','PROMOTION_PDF','source_file',v_memo.source_file,'period',v_memo.period,'memo_type','MEMO_LIST',
        'printed_memo_number',coalesce(v_printed,''),'previous_campaign',coalesce(v_existing,''),'campaign',v_name,'total_products',v_memo.product_count));
  return jsonb_build_object('changed',true,'campaign',v_name);
end;$$;
revoke all on function public.ptg_import_named_promotion_pdf(text,text,text,uuid,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.ptg_import_named_promotion_pdf(text,text,text,uuid,jsonb,text,text) to service_role;
revoke all on function public.ptg_rename_pdf_promotion(text,text,uuid) from public,anon,authenticated;
grant execute on function public.ptg_rename_pdf_promotion(text,text,uuid) to service_role;
notify pgrst,'reload schema';

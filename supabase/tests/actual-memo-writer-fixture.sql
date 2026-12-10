-- DISPOSABLE TEST ONLY. Existing production function definitions obtained
-- from read-only catalog metadata, not a dump of any business records.
-- Tables and users come from the existing synthetic fixtures.
CREATE OR REPLACE FUNCTION public.import_subdealer_price_memo(p_memo_id text, p_period text, p_source_file text, p_imported_by uuid, p_duplicate_action text, p_products jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_start date;
  v_result jsonb;
  v_incoming text[];
  v_memo_id text := p_memo_id;
begin
  if p_memo_id is null or btrim(p_memo_id) = ''
     or p_memo_id !~ '^(SUBCON-[0-9]+|SUBD?20[0-9]{2}-[0-9]+)$'
     or p_duplicate_action not in ('SKIP', 'REPLACE')
     or jsonb_typeof(p_products) <> 'array' or jsonb_array_length(p_products) = 0
     or jsonb_array_length(p_products) > 10000 then
    raise exception 'Invalid subdealer memo import input';
  end if;
  v_start := public.ptg_period_start(p_period);
  if v_start is null or public.ptg_period_end(p_period) is null or public.ptg_period_end(p_period) < v_start then
    raise exception 'Subdealer memo needs readable start/end dates';
  end if;
  select array_agg(distinct public.ptg_srp_barcode_key(x->>'barcode'))
  into v_incoming from jsonb_array_elements(p_products) x;
  if array_length(v_incoming,1) <> jsonb_array_length(p_products) then
    raise exception 'Duplicate barcode in subdealer memo';
  end if;
  if exists (select 1 from unnest(v_incoming) code where code is null or code = '') then
    raise exception 'A subdealer product barcode is blank';
  end if;

  -- Serialize overlapping memo imports and inspect current per-product prices.
  perform pg_advisory_xact_lock(20261108, 107);
  if exists (select 1 from public.price_memos old where old.branch_id is null and old.memo_id=p_memo_id and public.ptg_period_start(old.period) is distinct from v_start) then
    -- SUB2026-045 effective 2026-12-01 becomes SUB2026-20261201-045.
    v_memo_id := regexp_replace(p_memo_id, '-([0-9]+)$', '-' || to_char(v_start, 'YYYYMMDD') || '-\1');
  end if;
  if exists (select 1 from public.price_memos old where old.branch_id is null and old.memo_id=v_memo_id and public.ptg_period_start(old.period) is distinct from v_start) then
    raise exception 'Use a distinct subdealer memo ID for a different effective start date';
  end if;
  if exists (
    select 1 from public.memo_products item
    join public.price_memos old on old.id=item.memo_id
    join public.ptg_memo_campaigns campaign on campaign.memo_number=old.memo_id
    where campaign.campaign='SUBDEALER' and old.branch_id is null
      and public.ptg_srp_barcode_key(item.barcode)=any(v_incoming)
      -- Sequence resolves conflicts only within the same effective start date.
      and public.ptg_period_start(old.period)=v_start
      and coalesce(substring(old.memo_id from '([0-9]+)$'), '9223372036854775807')::bigint
          >= substring(p_memo_id from '([0-9]+)$')::bigint
      and old.memo_id <> v_memo_id
  ) then
    raise exception 'A higher or equal numeric subdealer memo ID already supplies this barcode; older or ambiguous memo cannot replace it';
  end if;

  -- Replacing an existing memo must not remove unsubmitted products from it.
  if p_duplicate_action='REPLACE' and exists (
    select 1 from public.memo_products item
    join public.price_memos old on old.id=item.memo_id
    join public.ptg_memo_campaigns campaign on campaign.memo_number=old.memo_id
    where campaign.campaign='SUBDEALER' and old.branch_id is null
      and old.memo_id=v_memo_id
      and public.ptg_srp_barcode_key(item.barcode) <> all(v_incoming)
  ) then
    raise exception 'Partial replacement of the same memo would discard unaffected products';
  end if;

  v_result := public.import_price_memo(
    null::uuid, v_memo_id, p_period, 'MEMO_LIST', p_source_file,
    p_imported_by, p_duplicate_action, p_products, 'SUBDEALER'
  );
  if (v_result->>'skipped')::boolean then
    return v_result || jsonb_build_object('supersededProductsRemoved',0,'storedMemoId',v_memo_id);
  end if;

  -- Preserve other memo revisions; date-aware search decides which is effective.
  return v_result || jsonb_build_object('supersededProductsRemoved',0,'emptiedMemosDeleted',0,'storedMemoId',v_memo_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.ptg_import_named_promotion_pdf(p_memo_id text, p_period text, p_source_file text, p_imported_by uuid, p_products jsonb, p_campaign text, p_printed_memo_number text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
end;$function$;

CREATE OR REPLACE FUNCTION public.ptg_import_shared_promotion_pdf(p_memo_id text, p_period text, p_source_file text, p_imported_by uuid, p_products jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_memo public.price_memos%rowtype;
  v_start date;
  v_end date;
  v_added integer;
  v_count integer;
  v_exists boolean;
  v_uploaded_at timestamptz := clock_timestamp();
begin
  if not exists (
    select 1 from public.user_profiles
    where id=p_imported_by and role_key='SYSTEM_ADMIN' and is_active
      and not must_change_password
  ) then
    raise exception using errcode='42501', message='Only an active System Admin can import shared promotion PDFs';
  end if;
  if p_memo_id is null or p_memo_id !~ '^PDF-[0-9a-f]{64}$'
    or p_source_file is null or p_source_file !~* '\.pdf$' or length(p_source_file)>240 then
    raise exception using errcode='22023', message='A valid PDF memo identifier and source file are required';
  end if;
  if p_period is null or p_period !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} to [0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception using errcode='22023', message='Confirmed start and end dates are required';
  end if;
  v_start := left(p_period,10)::date;
  v_end := right(p_period,10)::date;
  if v_start>v_end then raise exception using errcode='22023', message='End date precedes start date'; end if;
  if jsonb_typeof(p_products) is distinct from 'array' then
    raise exception using errcode='22023', message='Product rows must be an array';
  end if;
  if jsonb_array_length(p_products) not between 1 and 10000 then
    raise exception using errcode='22023', message='One to 10000 approved products are required';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_products) as x(
      brand text,category text,barcode text,model text,srp numeric,cash_payment numeric,tag_this numeric,
      months_6 numeric,months_9 numeric,months_12 numeric,months_18 numeric,months_24 numeric,remarks text)
    where nullif(btrim(x.brand),'') is null or length(x.brand)>120
      or nullif(btrim(x.barcode),'') is null or length(x.barcode)>100
      or nullif(btrim(x.model),'') is null or length(x.model)>240
      or length(coalesce(x.category,''))>160 or length(coalesce(x.remarks,''))>500
      or x.tag_this is null or x.tag_this<=0
      or exists (select 1 from unnest(array[x.srp,x.cash_payment,x.tag_this,x.months_6,x.months_9,
        x.months_12,x.months_18,x.months_24]) as amount(value)
        where value is not null and (value not between 0 and 9999999999.99 or value<>round(value,2)))
  ) then
    raise exception using errcode='22023', message='An approved offer contains an invalid identifier or price';
  end if;

  -- Serialize with the ordinary memo path; never prune or replace regular memo rows.
  perform pg_advisory_xact_lock(20261108,107);
  select * into v_memo from public.price_memos where branch_id is null and memo_id=p_memo_id;
  v_exists := found;
  if v_exists then
    if v_memo.period is distinct from p_period or v_memo.memo_type is distinct from 'MEMO_LIST'
      or coalesce(v_memo.source_file,'') !~* '\.pdf$' then
      raise exception using errcode='22023', message='The existing PDF memo has incompatible metadata; review before retrying';
    end if;
  else
    insert into public.price_memos
      (branch_id,memo_id,period,memo_type,source_file,product_count,imported_by,imported_at)
    values(null,p_memo_id,p_period,'MEMO_LIST',p_source_file,0,p_imported_by,v_uploaded_at)
    returning * into v_memo;
  end if;

  -- Deduplicate identical offers both within this request and across retries.
  -- Distinct prices, model descriptions or restrictions remain distinct.
  with incoming as (
    select distinct btrim(x.brand) as brand,coalesce(x.category,'') as category,btrim(x.barcode) as barcode,
      btrim(x.model) as model,coalesce(x.srp,0) as srp,coalesce(x.cash_payment,0) as cash_payment,
      x.tag_this,coalesce(x.months_6,0) as months_6,coalesce(x.months_9,0) as months_9,
      coalesce(x.months_12,0) as months_12,coalesce(x.months_18,0) as months_18,
      coalesce(x.months_24,0) as months_24,coalesce(x.remarks,'') as remarks
    from jsonb_to_recordset(p_products) as x(
      brand text,category text,barcode text,model text,srp numeric,cash_payment numeric,tag_this numeric,
      months_6 numeric,months_9 numeric,months_12 numeric,months_18 numeric,months_24 numeric,remarks text)
  )
  insert into public.memo_products (
    memo_id,period,source_file,brand,category,barcode,model,srp,cash_payment,tag_this,
    months_6,months_9,months_12,months_18,months_24,remarks,eligible_for_price_tag,price_tag_status,imported_at
  )
  select v_memo.id,p_period,v_memo.source_file,x.brand,x.category,x.barcode,x.model,x.srp,x.cash_payment,x.tag_this,
    x.months_6,x.months_9,x.months_12,x.months_18,x.months_24,x.remarks,true,'ELIGIBLE',v_uploaded_at
  from incoming x
  where not exists (
    select 1 from public.memo_products p where p.memo_id=v_memo.id
      and (p.brand,p.category,p.barcode,p.model,p.srp,p.cash_payment,p.tag_this,p.months_6,p.months_9,
        p.months_12,p.months_18,p.months_24,p.remarks) is not distinct from
          (x.brand,x.category,x.barcode,x.model,x.srp,x.cash_payment,x.tag_this,x.months_6,x.months_9,
        x.months_12,x.months_18,x.months_24,x.remarks)
  );
  get diagnostics v_added=row_count;
  select count(*) into v_count from public.memo_products where memo_id=v_memo.id;
  update public.price_memos set product_count=v_count where id=v_memo.id;
  return jsonb_build_object('skipped',v_added=0,'duplicate',v_exists,'addedProducts',v_added,
    'totalProducts',v_count,'memoRecordId',v_memo.id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.ptg_period_end(value text)
 RETURNS date
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  result text;
  parts text[] := regexp_match(btrim(value), '^([A-Za-z]+)[[:space:]]+([0-9]{1,2})[[:space:]]*[-–—][[:space:]]*([0-9]{1,2}),?[[:space:]]+([0-9]{4})$');
begin
  if parts is not null then return concat_ws(' ', parts[1], parts[3], parts[4])::date; end if;
  result := substring(btrim(value) from '([A-Za-z]+[[:space:]]+[0-9]{1,2},?[[:space:]]+[0-9]{4})$');
  if result is null then result := substring(btrim(value) from '([0-9]{4}-[0-9]{2}-[0-9]{2})$'); end if;
  return result::date;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ptg_period_start(value text)
 RETURNS date
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare parts text[] := regexp_match(btrim(value), '^([A-Za-z]+)[[:space:]]+([0-9]{1,2})[[:space:]]*[-–—][[:space:]]*([0-9]{1,2}),?[[:space:]]+([0-9]{4})$');
begin
  if parts is not null then return concat_ws(' ', parts[1], parts[2], parts[4])::date; end if;
  return substring(btrim(value) from '^[0-9]{4}-[0-9]{2}-[0-9]{2}|^[A-Za-z]+[[:space:]]+[0-9]{1,2},?[[:space:]]+[0-9]{4}')::date;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ptg_srp_barcode_key(barcode text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select case when btrim(barcode) ~ '^[0-9]+$'
    then coalesce(nullif(ltrim(btrim(barcode), '0'), ''), '0')
    else upper(btrim(barcode)) end
$function$;
grant select,insert,update on public.price_memos,public.memo_products,public.ptg_memo_campaigns to service_role;

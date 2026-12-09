-- Candidate installation only; preserve existing primary keys, rows and grants.
-- Existing original memo numbers remain unchanged. Only a colliding type uses an internal suffix.
begin;
CREATE OR REPLACE FUNCTION public.import_price_memo(p_branch_id uuid, p_memo_id text, p_period text, p_memo_type text, p_source_file text, p_imported_by uuid, p_duplicate_action text, p_products jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_memo public.price_memos%rowtype;
  v_exists boolean;
  v_count integer;
  v_start date;
  v_saved_start date;
  v_uploaded_at timestamptz;
  v_printed_id text;
  v_scoped_id text;
  v_plain_type text;
  v_scoped_type text;
begin
  if p_duplicate_action not in ('SKIP','REPLACE') then raise exception 'Invalid duplicate action'; end if;
  if p_memo_type not in ('MEMO_LIST','KIOSK_MEMO_LIST') then raise exception 'Invalid memo type'; end if;
  if p_memo_id is null or btrim(p_memo_id) = '' then raise exception 'Memo number is required'; end if;
  if jsonb_typeof(p_products) <> 'array' then raise exception 'Products must be a JSON array'; end if;

  if p_memo_id ~ '^PDF-[0-9a-f]{64}$' and coalesce(p_source_file, '') ilike '%.pdf' then
    raise exception 'Direct PDF promotion imports are unavailable.';
  end if;

  perform pg_advisory_xact_lock(20261108, 107);
  -- MACSBE exports a regular and a kiosk workbook with the same printed memo
  -- number. Preserve existing storage keys; allocate a typed key only when
  -- needed. All writers use the same lock, including individual importers.
  v_printed_id := btrim(p_memo_id);
  if v_printed_id ~ '~(KIOSK|REGULAR)
  v_start := public.ptg_period_start(p_period);
  if v_start is null then
    raise exception 'A readable Period Covered start date is required';
  end if;

  select exists(
    select 1 from public.price_memos
    where branch_id is not distinct from p_branch_id and memo_id=p_memo_id
  ) into v_exists;
  if v_exists and p_duplicate_action='SKIP' then
    return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',0,'storedMemoId',p_memo_id,'printedMemoNumber',v_printed_id);
  end if;

  if v_exists then
    select public.ptg_period_start(period) into v_saved_start
    from public.price_memos where branch_id is not distinct from p_branch_id and memo_id = p_memo_id;
    if v_saved_start is null or v_saved_start > v_start then
      return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',0,'olderPeriod',true,'storedMemoId',p_memo_id,'printedMemoNumber',v_printed_id);
    end if;
  end if;

  if p_branch_id is null then
    insert into public.price_memos
      (branch_id,memo_id,period,memo_type,source_file,product_count,imported_by,imported_at)
    values
      (null,p_memo_id,coalesce(p_period,''),p_memo_type,coalesce(p_source_file,''),0,p_imported_by,v_uploaded_at)
    on conflict (memo_id) where branch_id is null do update set
      period=excluded.period,memo_type=excluded.memo_type,source_file=excluded.source_file,
      product_count=0,imported_by=excluded.imported_by,imported_at=v_uploaded_at
    returning * into v_memo;
  else
    insert into public.price_memos
      (branch_id,memo_id,period,memo_type,source_file,product_count,imported_by,imported_at)
    values
      (p_branch_id,p_memo_id,coalesce(p_period,''),p_memo_type,coalesce(p_source_file,''),0,p_imported_by,v_uploaded_at)
    on conflict (branch_id,memo_id) do update set
      period=excluded.period,memo_type=excluded.memo_type,source_file=excluded.source_file,
      product_count=0,imported_by=excluded.imported_by,imported_at=v_uploaded_at
    returning * into v_memo;
  end if;

  delete from public.memo_products where memo_id=v_memo.id;
  insert into public.memo_products (
    memo_id,period,source_file,brand,category,barcode,model,srp,cash_payment,tag_this,
    months_6,months_9,months_12,months_18,months_24,remarks,eligible_for_price_tag,price_tag_status,imported_at
  )
  select v_memo.id,coalesce(x.period,''),coalesce(x.source_file,''),coalesce(x.brand,''),coalesce(x.category,''),
    coalesce(x.barcode,''),coalesce(x.model,''),coalesce(x.srp,0),coalesce(x.cash_payment,0),coalesce(x.tag_this,0),
    coalesce(x.months_6,0),coalesce(x.months_9,0),coalesce(x.months_12,0),coalesce(x.months_18,0),
    coalesce(x.months_24,0),coalesce(x.remarks,''),coalesce(x.eligible_for_price_tag,false),coalesce(x.price_tag_status,''),v_uploaded_at
  from jsonb_to_recordset(p_products) as x(
    period text,source_file text,brand text,category text,barcode text,model text,srp numeric,cash_payment numeric,
    tag_this numeric,months_6 numeric,months_9 numeric,months_12 numeric,months_18 numeric,months_24 numeric,
    remarks text,eligible_for_price_tag boolean,price_tag_status text
  );
  get diagnostics v_count=row_count;
  update public.price_memos set product_count=v_count where id=v_memo.id;
  return jsonb_build_object('skipped',false,'duplicate',v_exists,'totalProducts',v_count,'memoRecordId',v_memo.id,'storedMemoId',p_memo_id,'printedMemoNumber',v_printed_id);
end;
$function$
 then
    raise exception using errcode='22023',message='Use the original printed memo number, not an internal storage key';
  end if;
  v_scoped_id := v_printed_id || case when p_memo_type='KIOSK_MEMO_LIST' then '~KIOSK' else '~REGULAR' end;
  select memo_type into v_plain_type from public.price_memos
    where branch_id is not distinct from p_branch_id and memo_id=v_printed_id;
  select memo_type into v_scoped_type from public.price_memos
    where branch_id is not distinct from p_branch_id and memo_id=v_scoped_id;
  if v_scoped_type is not null and (v_scoped_type<>p_memo_type or v_plain_type=p_memo_type) then
    raise exception using errcode='22023',message='Ambiguous memo storage keys; reconcile before importing';
  end if;
  if v_scoped_type=p_memo_type or (v_plain_type is not null and v_plain_type<>p_memo_type) then
    p_memo_id := v_scoped_id;
  else
    p_memo_id := v_printed_id;
  end if;
  v_uploaded_at := clock_timestamp();
  v_start := public.ptg_period_start(p_period);
  if v_start is null then
    raise exception 'A readable Period Covered start date is required';
  end if;

  select exists(
    select 1 from public.price_memos
    where branch_id is not distinct from p_branch_id and memo_id=p_memo_id
  ) into v_exists;
  if v_exists and p_duplicate_action='SKIP' then
    return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',0,'storedMemoId',p_memo_id,'printedMemoNumber',v_printed_id);
  end if;

  if v_exists then
    select public.ptg_period_start(period) into v_saved_start
    from public.price_memos where branch_id is not distinct from p_branch_id and memo_id = p_memo_id;
    if v_saved_start is null or v_saved_start > v_start then
      return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',0,'olderPeriod',true);
    end if;
  end if;

  if p_branch_id is null then
    insert into public.price_memos
      (branch_id,memo_id,period,memo_type,source_file,product_count,imported_by,imported_at)
    values
      (null,p_memo_id,coalesce(p_period,''),p_memo_type,coalesce(p_source_file,''),0,p_imported_by,v_uploaded_at)
    on conflict (memo_id) where branch_id is null do update set
      period=excluded.period,memo_type=excluded.memo_type,source_file=excluded.source_file,
      product_count=0,imported_by=excluded.imported_by,imported_at=v_uploaded_at
    returning * into v_memo;
  else
    insert into public.price_memos
      (branch_id,memo_id,period,memo_type,source_file,product_count,imported_by,imported_at)
    values
      (p_branch_id,p_memo_id,coalesce(p_period,''),p_memo_type,coalesce(p_source_file,''),0,p_imported_by,v_uploaded_at)
    on conflict (branch_id,memo_id) do update set
      period=excluded.period,memo_type=excluded.memo_type,source_file=excluded.source_file,
      product_count=0,imported_by=excluded.imported_by,imported_at=v_uploaded_at
    returning * into v_memo;
  end if;

  delete from public.memo_products where memo_id=v_memo.id;
  insert into public.memo_products (
    memo_id,period,source_file,brand,category,barcode,model,srp,cash_payment,tag_this,
    months_6,months_9,months_12,months_18,months_24,remarks,eligible_for_price_tag,price_tag_status,imported_at
  )
  select v_memo.id,coalesce(x.period,''),coalesce(x.source_file,''),coalesce(x.brand,''),coalesce(x.category,''),
    coalesce(x.barcode,''),coalesce(x.model,''),coalesce(x.srp,0),coalesce(x.cash_payment,0),coalesce(x.tag_this,0),
    coalesce(x.months_6,0),coalesce(x.months_9,0),coalesce(x.months_12,0),coalesce(x.months_18,0),
    coalesce(x.months_24,0),coalesce(x.remarks,''),coalesce(x.eligible_for_price_tag,false),coalesce(x.price_tag_status,''),v_uploaded_at
  from jsonb_to_recordset(p_products) as x(
    period text,source_file text,brand text,category text,barcode text,model text,srp numeric,cash_payment numeric,
    tag_this numeric,months_6 numeric,months_9 numeric,months_12 numeric,months_18 numeric,months_24 numeric,
    remarks text,eligible_for_price_tag boolean,price_tag_status text
  );
  get diagnostics v_count=row_count;
  update public.price_memos set product_count=v_count where id=v_memo.id;
  return jsonb_build_object('skipped',false,'duplicate',v_exists,'totalProducts',v_count,'memoRecordId',v_memo.id);
end;
$function$;
CREATE OR REPLACE FUNCTION public.import_price_memo(p_branch_id uuid, p_memo_id text, p_period text, p_memo_type text, p_source_file text, p_imported_by uuid, p_duplicate_action text, p_products jsonb, p_campaign text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  result jsonb;
  campaign_name text := nullif(upper(btrim(regexp_replace(p_campaign, '[[:space:]]+', ' ', 'g'))), '');
begin
  if length(campaign_name) > 80 or (campaign_name is not null and p_branch_id is not null) then
    raise exception 'A campaign name of at most 80 characters is allowed for shared memos';
  end if;
  result := public.import_price_memo(
    p_branch_id, p_memo_id, p_period, p_memo_type, p_source_file,
    p_imported_by, p_duplicate_action, p_products
  );
  if campaign_name is not null and (result->>'skipped')::boolean is false then
    insert into public.ptg_memo_campaigns (memo_number, campaign)
    values (coalesce(result->>'storedMemoId',p_memo_id), campaign_name)
    on conflict (memo_number) do update set campaign = excluded.campaign;
  end if;
  return result;
end;
$function$;
commit;

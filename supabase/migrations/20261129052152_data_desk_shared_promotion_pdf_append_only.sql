-- Verified on Branchline Integration Staging; seven rollback-only assertions passed.
-- Dedicated append-only path; the ordinary workbook memo RPC remains unchanged.
begin;
create or replace function public.ptg_import_shared_promotion_pdf(
  p_memo_id text, p_period text, p_source_file text, p_imported_by uuid, p_products jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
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
revoke all on function public.ptg_import_shared_promotion_pdf(text,text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ptg_import_shared_promotion_pdf(text,text,text,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;

-- Suppliers reuse printed subdealer memo numbers across effective periods
-- (e.g. SUB2026-045 for November Haier and December Fujidenzo). Keep the
-- earlier memo intact and store the new one under a start-date-qualified ID
-- that ends in the same sequence number, so sequence priority is unchanged.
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

revoke all on function public.import_subdealer_price_memo(text,text,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.import_subdealer_price_memo(text,text,text,uuid,text,jsonb) to service_role;

-- INCIDENT RECORD ONLY: already executed in production; do not replay.
-- Preserve effective subdealer offers and rank upcoming dates separately.
CREATE OR REPLACE FUNCTION public.import_subdealer_price_memo(p_memo_id text, p_period text, p_source_file text, p_imported_by uuid, p_duplicate_action text, p_products jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_start date;
  v_result jsonb;
  v_new_id uuid;
  v_incoming text[];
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
      and old.memo_id <> p_memo_id
  ) then
    raise exception 'A higher or equal numeric subdealer memo ID already supplies this barcode; older or ambiguous memo cannot replace it';
  end if;

  -- Replacing an existing memo must not remove unsubmitted products from it.
  if p_duplicate_action='REPLACE' and exists (
    select 1 from public.memo_products item
    join public.price_memos old on old.id=item.memo_id
    join public.ptg_memo_campaigns campaign on campaign.memo_number=old.memo_id
    where campaign.campaign='SUBDEALER' and old.branch_id is null
      and old.memo_id=p_memo_id
      and public.ptg_srp_barcode_key(item.barcode) <> all(v_incoming)
  ) then
    raise exception 'Partial replacement of the same memo would discard unaffected products';
  end if;

  v_result := public.import_price_memo(
    null::uuid, p_memo_id, p_period, 'MEMO_LIST', p_source_file,
    p_imported_by, p_duplicate_action, p_products, 'SUBDEALER'
  );
  if (v_result->>'skipped')::boolean then
    return v_result || jsonb_build_object('supersededProductsRemoved',0);
  end if;
  v_new_id := (v_result->>'memoRecordId')::uuid;

  -- Preserve other memo revisions; date-aware search decides which is effective.
  return v_result || jsonb_build_object('supersededProductsRemoved',0,'emptiedMemosDeleted',0);
end;
$function$;
CREATE OR REPLACE FUNCTION public.ptg_ordered_product_search_secure(p_query text, p_branch_id uuid, p_system_admin boolean, p_page integer, p_stock_barcodes text[], p_promotions_only boolean, p_campaign text, p_regular_only boolean, p_include_subdealer boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with input as (
    select lower(btrim(coalesce(p_query, ''))) as needle, (current_timestamp at time zone 'Asia/Manila')::date as today
  ), memo_periods as (
    select memo.*, public.ptg_period_start(memo.period) as opens_on,
      public.ptg_period_end(memo.period) as closes_on, c.campaign as named_campaign
    from public.price_memos memo
    left join public.ptg_memo_campaigns c on c.memo_number = memo.memo_id and memo.branch_id is null
    where (p_system_admin or memo.branch_id is null or memo.branch_id = p_branch_id)
      and ((p_include_subdealer and c.campaign = 'SUBDEALER')
        or (not p_include_subdealer and c.campaign is distinct from 'SUBDEALER'))
  ), classified_memos as (
    select memo.*, coalesce(named_campaign, case
      when opens_on = date '2026-11-14' and closes_on = date '2026-11-22' then '7MBDS'
    end) as campaign
    from memo_periods memo
  ), scheduled_memos as (
    select memo.*, case
      when campaign = '7MBDS' and opens_on = date '2026-11-14' and closes_on = date '2026-11-22'
      then date '2026-11-16' else opens_on
    end as selling_starts_on
    from classified_memos memo
  ), memo_candidates as (
    select m.id, m.memo_id, memo.source_file, m.brand, m.category, m.barcode, m.model,
      coalesce(nullif(btrim(pm.description), ''), m.model) as description,
      coalesce(pm.sub_category, '') as sub_category, m.srp, m.cash_payment,
      m.tag_this, m.months_6, m.months_9, m.months_12, m.months_18, m.months_24,
      m.remarks, m.eligible_for_price_tag, m.price_tag_status,
      memo.campaign, memo.opens_on, memo.selling_starts_on, memo.closes_on, memo.imported_at,
      memo.campaign is not null and i.today < memo.selling_starts_on as early_print_only,
      public.ptg_srp_barcode_key(m.barcode) as barcode_key,
      (length(i.needle) < 2 or strpos(lower(m.barcode), i.needle) > 0
        or strpos(lower(m.brand), i.needle) > 0 or strpos(lower(m.model), i.needle) > 0
        or strpos(lower(pm.description), i.needle) > 0
        or (i.needle ~ '^[0-9]+$' and public.ptg_srp_barcode_key(m.barcode) = public.ptg_srp_barcode_key(i.needle))) as matches_query,
      jsonb_build_object('branch_id', memo.branch_id, 'memo_id', memo.memo_id, 'period', memo.period,
        'memo_type', memo.memo_type, 'created_at', memo.imported_at, 'source_file', memo.source_file) as price_memos
    from public.memo_products m
    join scheduled_memos memo on memo.id = m.memo_id
    left join lateral (
      select p.description, p.sub_category
      from public.product_master p
      where p.barcode in (m.barcode, public.ptg_srp_barcode_key(m.barcode),
        case when m.barcode ~ '^[0-9]+$' and length(public.ptg_srp_barcode_key(m.barcode)) <= 8
          then lpad(public.ptg_srp_barcode_key(m.barcode), 8, '0') end)
      order by
        (upper(btrim(coalesce(p.description, ''))) = upper(btrim(m.model))) asc,
        length(btrim(coalesce(p.description, ''))) desc,
        p.updated_at desc,
        (p.barcode = m.barcode) desc, p.barcode
      limit 1
    ) pm on true
    cross join input i
    where (
      (memo.campaign = 'SUBDEALER' and p_include_subdealer)
      or (memo.campaign is distinct from 'SUBDEALER'
        and (not p_promotions_only or (memo.campaign is not null and (p_campaign is null or memo.campaign = p_campaign)))
        and (not p_regular_only or (memo.campaign is null and memo.memo_id !~ '^PDF-[0-9a-f]{64}$'))
      )
    )
    and (memo.campaign = 'SUBDEALER' or public.ptg_pdf_promotion_current(memo.memo_id, memo.period))
    and (memo.campaign = 'SUBDEALER' or memo.memo_id ~ '^PDF-[0-9a-f]{64}$'
       or (memo.opens_on <= i.today and (memo.campaign is null or memo.closes_on >= i.today)))
  ), memo_rows as (
    select r.id,r.memo_id,r.source_file,r.brand,r.category,r.barcode,r.model,r.description,
      r.sub_category,r.srp,r.cash_payment,r.tag_this,r.months_6,r.months_9,r.months_12,
      r.months_18,r.months_24,r.remarks,r.eligible_for_price_tag,r.price_tag_status,
      r.campaign,r.selling_starts_on,r.closes_on as selling_ends_on,r.early_print_only,r.price_memos
    from (
      select c.*, dense_rank() over (
        partition by case when (c.price_memos->>'memo_id') ~ '^PDF-[0-9a-f]{64}$'
          then c.id::text else c.barcode_key end, c.campaign,
          case when c.campaign='SUBDEALER' and c.early_print_only then c.opens_on end
        order by c.opens_on desc nulls last,
          case when c.campaign='SUBDEALER' then substring(c.price_memos->>'memo_id' from '([0-9]+)$')::numeric end desc nulls last,
          c.imported_at desc, c.memo_id desc
      ) as offer_rank,
      bool_or(c.matches_query) over (partition by c.barcode_key) as barcode_matches
      from memo_candidates c
    ) r where (r.offer_rank = 1 or p_promotions_only)
      and (r.matches_query or (not p_promotions_only and r.barcode_matches))
  ), matched_indoor_models as (
    -- The memo filter applies to price offers; an SRP-only outdoor is a
    -- companion to the selected indoor model, not itself a memo offer.
    select distinct upper(btrim(m.brand)) as brand,
      public.ptg_aircon_model_key(m.brand, m.model) as model_key
    from memo_rows m
    where (upper(coalesce(m.category, '')) like '%AIRCON%'
           or upper(coalesce(m.description, '')) like '%AIRCON%')
      and upper(coalesce(m.description, '')) not like '%OUTDOOR%'
      and nullif(btrim(m.model), '') is not null
      and (p_stock_barcodes is null or public.ptg_srp_barcode_key(m.barcode) = any(p_stock_barcodes))
  ), srp_candidates as (
    -- Preserve existing unfiltered behavior and keyword search.
    select s.* from public.ptg_search_srp_fallback(
      (select needle from input), p_branch_id, p_system_admin
    ) s
    where not p_include_subdealer and not p_promotions_only and not p_regular_only
    union all
    -- With a memo filter, include ONLY outdoor units that pair with an
    -- indoor memo offer surviving that filter. Search terms need not
    -- occur in the different outdoor model code (LG HSN vs HSU).
    select s.* from public.ptg_search_srp_fallback(
      ''::text, p_branch_id, p_system_admin
    ) s
    where not p_include_subdealer and (p_promotions_only or p_regular_only)
      and upper(s.model) like '%OUTDOOR%'
      and exists (
        select 1 from matched_indoor_models m
        where m.brand = upper(btrim(s.brand))
          and m.model_key = public.ptg_aircon_model_key(s.brand, s.model)
      )
  ), srp_rows as (
    select s.id, s.barcode, s.model, s.brand, s.srp, s.sub_category,
      coalesce(nullif(btrim(pm.description), ''), s.model) as description
    from srp_candidates s
    left join lateral (
      select p.description
      from public.product_master p
      where p.barcode in (s.barcode, public.ptg_srp_barcode_key(s.barcode),
        case when s.barcode ~ '^[0-9]+$' and length(public.ptg_srp_barcode_key(s.barcode)) <= 8
          then lpad(public.ptg_srp_barcode_key(s.barcode), 8, '0') end)
      order by
        (upper(btrim(coalesce(p.description, ''))) = upper(btrim(s.model))) asc,
        length(btrim(coalesce(p.description, ''))) desc,
        p.updated_at desc,
        (p.barcode = s.barcode) desc, p.barcode
      limit 1
    ) pm on true
  ), memo_offer_rows as (
    select m.*,
      case
        when upper(btrim(coalesce(m.remarks, ''))) ~ '^FREE[[:space:]]+((FIRST|1ST)[[:space:]]+)?10[[:space:]]*(FT|FEET|F)[[:space:].]*((FIRST|1ST)[[:space:]]+)?INSTALLATION'
          or upper(btrim(coalesce(m.remarks, ''))) ~ '^FREE[[:space:]]+INSTALLATION[[:space:]]+((1ST|FIRST)[[:space:]]+)?10[[:space:]]*(FT|FEET)'
          then 'FREE'
        when upper(btrim(coalesce(m.remarks, ''))) ~ '^UNIT[[:space:]]+ONLY' then 'UNIT'
        else 'OTHER'
      end as offer_kind,
      regexp_replace(regexp_replace(regexp_replace(
        upper(btrim(regexp_replace(coalesce(m.remarks, ''),
          '^(FREE[[:space:]]+((FIRST|1ST)[[:space:]]+)?10[[:space:]]*(FT|FEET|F)[[:space:].]*((FIRST|1ST)[[:space:]]+)?INSTALLATION([[:space:]]+ONLY)?|FREE[[:space:]]+INSTALLATION[[:space:]]+((1ST|FIRST)[[:space:]]+)?10[[:space:]]*(FT|FEET)|UNIT[[:space:]]+ONLY)[[:space:]./-]*',
          '', 'i'))),
        '[[:space:]]*/[[:space:]]*', '/', 'g'),
        '[[:space:]]+', ' ', 'g'),
        '^NEW[[:space:]]+MODEL', 'NEW') as offer_suffix
    from memo_rows m
  ), paired_memo_rows as (
    select m.*,
      count(*) filter (where m.offer_kind = 'FREE') over pair as matching_free_offers,
      jsonb_agg(to_jsonb(m) - 'offer_kind' - 'offer_suffix')
        filter (where m.offer_kind = 'UNIT') over pair as unit_only_offers
    from memo_offer_rows m
    window pair as (partition by m.memo_id, public.ptg_srp_barcode_key(m.barcode), m.offer_suffix)
  ), visible_memo_rows as (
    select * from paired_memo_rows
    where not (offer_kind = 'UNIT' and matching_free_offers > 0)
  ), products as (
    select 0 as source, m.id, m.brand, m.model, m.description, m.category, m.sub_category, m.remarks,
      (to_jsonb(m) - 'offer_kind' - 'offer_suffix' - 'matching_free_offers' - 'unit_only_offers') ||
        case when m.offer_kind = 'FREE' and m.unit_only_offers is not null
          then jsonb_build_object('unit_only_offer', m.unit_only_offers->0)
          else '{}'::jsonb end as payload
    from visible_memo_rows m
    union all
    select 1, s.id, s.brand, s.model, s.description, '', s.sub_category, '', to_jsonb(s) ||
      jsonb_build_object('cash_payment', s.srp, 'tag_this', s.srp, 'eligible_for_price_tag', false,
        'price_tag_status', 'SRP ONLY', 'price_memos', null)
    from srp_rows s
  ), aircon_models as (
    select p.*,
      length(i.needle) >= 2 and concat_ws(' ', p.sub_category, p.description, p.model) ~* 'SPLIT[ -]+TYPE' as is_split,
      length(i.needle) >= 2 and concat_ws(' ', p.category, p.sub_category, p.description, p.model)
        ~* '\m(AIR[ -]*CON(DITIONER|DITIONING)?|SPLIT[ -]+TYPE)\M' as is_aircon,
      concat_ws(' ', p.description, p.model) ~* '\mOUTDOOR\M' as is_outdoor,
      upper(coalesce(nullif(p.description, ''), p.model, '')) as model_text
    from products p cross join input i
    where p_stock_barcodes is null or public.ptg_srp_barcode_key(p.payload->>'barcode') = any(p_stock_barcodes)
  ), sort_keys as (
    select p.*,
      case when p.is_aircon then
        public.ptg_aircon_family_key(p.brand, p.model) end as family,
      case when p.is_aircon then public.ptg_aircon_model_key(p.brand, p.model) end as model_key,
      case when p.is_aircon then substring(concat_ws(' ', p.description, p.model)
        from '(?i)\m([0-9]+(?:[.][0-9]+)?)[[:space:]]*HP\y')::numeric end as capacity,
      case when p.is_aircon then case
        when p.is_outdoor then 2
        when p.remarks ~* 'UNIT[ -]+ONLY|WITHOUT[[:space:]]+INSTALLATION|NO[[:space:]]+INSTALLATION' then 1
        when p.remarks ~* 'INSTALLATION' then 0
        else 3 end end as installation
    from aircon_models p
  ), ordered as (
    select p.payload, p.is_outdoor, case
      when p.payload->>'campaign' = 'SUBDEALER' and coalesce((p.payload->>'early_print_only')::boolean,false) then 2
      when p.payload->>'campaign' = '7MBDS' then 2
      when p.payload->>'campaign' is not null or (p.payload->'price_memos'->>'memo_id') ~ '^PDF-[0-9a-f]{64}$' then 1
      else 0
    end as offer_position,
    row_number() over (order by case when p.is_split then 0 when p.is_aircon then 1 else p.source + 2 end,
      upper(p.brand), p.family nulls last, p.capacity nulls last, p.model_key nulls last,
      p.is_outdoor, p.installation nulls last,
      p.source, upper(p.model), p.id) as position
    from sort_keys p
  ), grouped as (
    select *, min(position) over (partition by public.ptg_srp_barcode_key(payload->>'barcode')) as first_position
    from ordered
  ), paged as (
    -- Exactly five offer rows per search page, rather than five barcodes.
    -- Keep family, capacity, model and offer ordering unchanged.
    select *, row_number() over (order by first_position, offer_position, case when payload->>'campaign'='SUBDEALER' and coalesce((payload->>'early_print_only')::boolean,false) then payload->>'selling_starts_on' end nulls last, position) as result_position
    from grouped
  )
  select jsonb_build_object('total', coalesce(max(result_position), 0), 'campaigns', (
      select coalesce(jsonb_agg(distinct m.campaign order by m.campaign), '[]'::jsonb)
      from scheduled_memos m cross join input i
      where m.product_count > 0 and m.campaign is not null and i.today between m.opens_on and m.closes_on
    ), 'products',
    coalesce(jsonb_agg(payload order by result_position)
      filter (where result_position between
      (greatest(1, least(p_page, 1000000)) - 1) * 5 + 1 and greatest(1, least(p_page, 1000000)) * 5), '[]'::jsonb))
  from paged
$function$;
select pg_advisory_xact_lock(20261108,107);
create temporary table ptg_recover_nov29 on commit drop as
select distinct on (d.row_snapshot->>'id') d.*
from private.ptg_memo_price_revisions d
where d.operation='DELETE' and d.memo_number ~ '^(SUBCON-[0-9]+|SUBD?20[0-9]{2}-[0-9]+)$'
and date '2026-11-29' between public.ptg_period_start(d.source_period) and public.ptg_period_end(d.source_period)
and exists (select 1 from private.ptg_memo_price_revisions i join public.memo_products p on p.id=(i.row_snapshot->>'id')::uuid join public.price_memos m on m.id=p.memo_id join public.ptg_memo_campaigns c on c.memo_number=m.memo_id and c.campaign='SUBDEALER' where i.transaction_id=d.transaction_id and i.operation='INSERT' and i.memo_number<>d.memo_number and public.ptg_srp_barcode_key(i.barcode)=public.ptg_srp_barcode_key(d.barcode) and public.ptg_period_start(i.source_period)>date '2026-11-29')
and not exists(select 1 from private.ptg_memo_price_revisions later where later.id>d.id and later.row_snapshot->>'id'=d.row_snapshot->>'id')
and not exists(select 1 from public.memo_products p where p.id=(d.row_snapshot->>'id')::uuid)
order by d.row_snapshot->>'id',d.id desc;
do $$ begin
if (select count(*) from pg_temp.ptg_recover_nov29) <> 613 then raise exception 'Recovery count changed; review before restoring'; end if;
if exists(select 1 from pg_temp.ptg_recover_nov29 d join public.price_memos m on (m.id=d.memo_record_id or (m.branch_id is null and m.memo_id=d.memo_number)) where m.id<>d.memo_record_id or m.memo_id<>d.memo_number or m.branch_id is not null or m.period<>d.source_period) then raise exception 'Memo header conflict'; end if;
if exists(select 1 from pg_temp.ptg_recover_nov29 d join public.ptg_memo_campaigns c on c.memo_number=d.memo_number where c.campaign<>'SUBDEALER') then raise exception 'Memo campaign conflict'; end if;
if exists(select 1 from pg_temp.ptg_recover_nov29 d join public.memo_products p on p.memo_id=d.memo_record_id and public.ptg_srp_barcode_key(p.barcode)=public.ptg_srp_barcode_key(d.barcode)) then raise exception 'Existing barcode conflict'; end if;
end $$;
insert into public.price_memos(id,branch_id,memo_id,period,source_file,product_count,imported_by,imported_at,memo_type)
select distinct on(d.memo_record_id) d.memo_record_id,null,d.memo_number,d.source_period,d.source_file,0,d.actor_user_id,(d.row_snapshot->>'imported_at')::timestamptz,'MEMO_LIST' from pg_temp.ptg_recover_nov29 d
where not exists(select 1 from public.price_memos m where m.id=d.memo_record_id)
order by d.memo_record_id,d.id desc;
insert into public.ptg_memo_campaigns(memo_number,campaign) select distinct memo_number,'SUBDEALER' from pg_temp.ptg_recover_nov29 on conflict(memo_number) do nothing;
insert into public.memo_products select (jsonb_populate_record(null::public.memo_products,d.row_snapshot)).* from pg_temp.ptg_recover_nov29 d;
update public.price_memos m set product_count=(select count(*) from public.memo_products p where p.memo_id=m.id) where m.id in (select distinct memo_record_id from pg_temp.ptg_recover_nov29);
do $$ declare v jsonb; begin
if (select count(*) from pg_temp.ptg_recover_nov29 d join public.memo_products p on p.id=(d.row_snapshot->>'id')::uuid where to_jsonb(p)=d.row_snapshot)<>613 then raise exception 'Restored snapshots differ'; end if;
v:=public.ptg_ordered_product_search_secure('00063471',null,true,1,null,false,null,false,true);
if not exists(select 1 from jsonb_array_elements(v->'products') x where x->'price_memos'->>'memo_id'='SUB2026-341' and (x->>'tag_this')::numeric=17965.94 and not (x->>'early_print_only')::boolean) or not exists(select 1 from jsonb_array_elements(v->'products') x where x->'price_memos'->>'memo_id'='SUB2026-357' and (x->>'tag_this')::numeric=18005.94 and (x->>'early_print_only')::boolean) then raise exception 'Current/upcoming verification failed'; end if;
end $$;
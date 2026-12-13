-- Candidate only. Apply in isolated staging and test before production.
-- Source fields: barcode, description, srp, category, sub_category. Existing
-- brands and blank source classifications are preserved. SRP is reference
-- pricing via the existing guarded writer, never a memo or stock update.
begin;
create schema if not exists ptg_recovery_private;
revoke all on schema ptg_recovery_private from public,anon,authenticated;
grant usage on schema ptg_recovery_private to service_role;
create table if not exists ptg_recovery_private.forecast_catalog_receipts (
 actor_id uuid not null, request_hash bytea not null,
 receipt_id uuid not null default gen_random_uuid(), summary jsonb not null,
 committed_at timestamptz not null default now(),
 primary key(actor_id,request_hash), unique(receipt_id)
);
alter table ptg_recovery_private.forecast_catalog_receipts enable row level security;
revoke all on ptg_recovery_private.forecast_catalog_receipts from public,anon,authenticated;
grant select,insert on ptg_recovery_private.forecast_catalog_receipts to service_role;

create or replace function public.ptg_forecast_catalog_import(p_actor uuid,p_session uuid,p_source text,p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
  h bytea; clean_rows jsonb; usable jsonb; rejected jsonb; prices jsonb;
  n_insert integer; n_update integer; n_srp integer:=0; result jsonb;
  receipt ptg_recovery_private.forecast_catalog_receipts%rowtype;
begin
  if not exists(select 1 from public.user_profiles u join public.app_sessions s on s.user_id=u.id
    where u.id=p_actor and s.id=p_session and u.role_key='SYSTEM_ADMIN' and u.is_active and not u.must_change_password
    and s.session_version=u.session_version and s.revoked_at is null and s.expires_at>now()
    and s.last_activity_at>=now()-case when s.remember_device then interval '7 days' else interval '30 minutes' end)
  then raise exception using errcode='42501',message='Active System Admin session required'; end if;
  if p_source is null or length(btrim(p_source)) not between 1 and 240 or p_rows is null
     or jsonb_typeof(p_rows)<>'array' then
    raise exception using errcode='22023',message='Invalid forecast catalog batch';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception using errcode='22023',message='Review 1–500 forecast catalog rows';
  end if;
  if exists(select 1 from jsonb_array_elements(p_rows) r where jsonb_typeof(r)<>'object'
    or exists(select 1 from unnest(array['barcode','description','category','sub_category']) k
      where jsonb_typeof(r->k) is distinct from 'string')
    or not coalesce(jsonb_typeof(r->'srp') in ('number','null'),false))
  then raise exception using errcode='22023',message='Invalid forecast catalog field types'; end if;
  if exists(select 1 from jsonb_to_recordset(p_rows) x(barcode text,description text,category text,sub_category text,srp numeric)
    where length(btrim(barcode)) not between 1 and 100 or length(btrim(description)) not between 1 and 500
      or length(btrim(category))>160 or length(btrim(sub_category))>160
      or srp<0 or srp>999999999999.99 or srp<>round(srp,2)
      or srp::text in ('NaN','Infinity','-Infinity'))
  then raise exception using errcode='22023',message='Invalid catalog field length or SRP'; end if;
  if exists(select 1 from jsonb_to_recordset(p_rows) x(barcode text)
    group by public.ptg_srp_barcode_key(btrim(barcode)) having count(*)>1)
  then raise exception using errcode='22023',message='Consolidate duplicate barcode identities'; end if;

  select jsonb_agg(jsonb_build_object('barcode',btrim(barcode),'description',btrim(description),
    'category',case when upper(btrim(category)) in ('UNASSIGNED','*UNASSIGNED','UNCLASSIFIED','UNKNOWN','N/A') then '' else btrim(category) end,
    'sub_category',case when upper(btrim(sub_category)) in ('UNASSIGNED','*UNASSIGNED','UNCLASSIFIED','UNKNOWN','N/A') then '' else btrim(sub_category) end,
    'srp',srp) order by btrim(barcode)) into clean_rows
  from jsonb_to_recordset(p_rows) x(barcode text,description text,category text,sub_category text,srp numeric);
  h:=sha256(convert_to(jsonb_build_array('ptg-forecast-catalog-v1',btrim(p_source),clean_rows)::text,'UTF8'));
  perform pg_advisory_xact_lock(hashtextextended('ptg-forecast-catalog:'||p_actor::text||':'||encode(h,'hex'),0));
  select * into receipt from ptg_recovery_private.forecast_catalog_receipts where actor_id=p_actor and request_hash=h;
  if found then return receipt.summary||jsonb_build_object('receiptId',receipt.receipt_id,'recovered',true); end if;

  -- Serialize against other master writes while resolving equivalent barcode
  -- spellings. Do not silently create a second master identity or choose
  -- between ambiguous existing identities.
  lock table public.product_master in share row exclusive mode;
  with incoming as (
    select *, public.ptg_srp_barcode_key(barcode) as code
    from jsonb_to_recordset(clean_rows) x(barcode text,description text,category text,sub_category text,srp numeric)
  ), matches as (
    select i.code,count(m.barcode) as hits,min(m.barcode) as existing
    from incoming i left join public.product_master m on public.ptg_srp_barcode_key(m.barcode)=i.code
    group by i.code
  ), prepared as (
    select i.*,m.hits,coalesce(m.existing,i.barcode) as target,
      (m.hits=1 or (m.hits=0 and i.category<>'' and i.sub_category<>'')) as accepted
    from incoming i join matches m on m.code=i.code
  )
  select coalesce(jsonb_agg(jsonb_build_object('barcode',target,'description',description,
      'category',category,'sub_category',sub_category,'srp',srp) order by target) filter(where accepted),'[]'::jsonb),
    coalesce(jsonb_agg(barcode order by barcode) filter(where not accepted),'[]'::jsonb),
    count(*) filter(where accepted and hits=0),count(*) filter(where accepted and hits=1)
  into usable,rejected,n_insert,n_update from prepared;

  insert into public.product_master(barcode,description,category,sub_category,source_file,imported_at,updated_at)
  select barcode,description,category,sub_category,btrim(p_source),now(),now()
  from jsonb_to_recordset(usable) x(barcode text,description text,category text,sub_category text,srp numeric)
  order by barcode
  on conflict(barcode) do update set
    description=excluded.description,
    category=coalesce(nullif(excluded.category,''),product_master.category),
    sub_category=coalesce(nullif(excluded.sub_category,''),product_master.sub_category),
    source_file=excluded.source_file,imported_at=excluded.imported_at,updated_at=excluded.updated_at;

  select coalesce(jsonb_agg(jsonb_build_object('barcode',barcode,'description',description,'srp',srp) order by barcode),'[]'::jsonb)
    into prices from jsonb_to_recordset(usable) x(barcode text,description text,srp numeric) where srp is not null;
  if jsonb_array_length(prices)>0 then
    n_srp:=public.ptg_import_srp(prices,btrim(p_source));
  end if;
  result:=jsonb_build_object('inserted',n_insert,'updated',n_update,'srps',n_srp,'excluded',rejected);
  insert into ptg_recovery_private.forecast_catalog_receipts(actor_id,request_hash,summary)
    values(p_actor,h,result) returning * into receipt;
  insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
    values(p_actor,null,'PRODUCT_MASTER','IMPORT',btrim(p_source),'SUCCESS','Five-field forecast catalog committed with receipt.',
      jsonb_build_object('receipt_id',receipt.receipt_id,'inserted',n_insert,'updated',n_update,'srps',n_srp,'excluded_count',jsonb_array_length(rejected)));
  return result||jsonb_build_object('receiptId',receipt.receipt_id,'recovered',false);
end $fn$;
revoke all on function public.ptg_forecast_catalog_import(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ptg_forecast_catalog_import(uuid,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;

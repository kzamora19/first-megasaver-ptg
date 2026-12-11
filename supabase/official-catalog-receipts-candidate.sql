-- Candidate installation unit only; never run against production during validation.
-- Receipt and catalog mutation commit in the same PostgreSQL transaction.
begin;
create schema if not exists ptg_recovery_private;
revoke all on schema ptg_recovery_private from public,anon,authenticated;
grant usage on schema ptg_recovery_private to service_role;
create table if not exists ptg_recovery_private.catalog_receipts (
 actor_id uuid not null, request_hash bytea not null,
 receipt_id uuid not null default gen_random_uuid(),
 products integer not null check(products between 1 and 25),
 committed_at timestamptz not null default now(),
 primary key(actor_id,request_hash),unique(receipt_id)
);
alter table ptg_recovery_private.catalog_receipts enable row level security;
revoke all on ptg_recovery_private.catalog_receipts from public,anon,authenticated;
grant select,insert on ptg_recovery_private.catalog_receipts to service_role;
create or replace function public.ptg_reviewed_catalog_receipt(p_actor uuid,p_session uuid,p_source text,p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare h bytea; receipt ptg_recovery_private.catalog_receipts%rowtype; n integer; clean_rows jsonb;
begin
 -- Only the trusted Edge Function can call the RPC. Recheck current app authorization in the same transaction.
 if not exists(select 1 from public.user_profiles u join public.app_sessions s on s.user_id=u.id
  where u.id=p_actor and s.id=p_session and u.role_key='SYSTEM_ADMIN' and u.is_active and not u.must_change_password
  and s.session_version=u.session_version and s.revoked_at is null and s.expires_at>now()
  and s.last_activity_at>=now()-case when s.remember_device then interval '7 days' else interval '30 minutes' end) then
  raise exception using errcode='42501',message='Active System Admin session required';
 end if;
 if p_source is null or length(btrim(p_source)) not between 1 and 240 or p_rows is null or jsonb_typeof(p_rows)<>'array' then
  raise exception using errcode='22023',message='Invalid reviewed catalog';
 end if;
 n:=jsonb_array_length(p_rows);
 if n not between 1 and 25 then raise exception using errcode='22023',message='Review 1–25 catalog rows';end if;
 if exists(select 1 from jsonb_array_elements(p_rows) r where jsonb_typeof(r)<>'object' or
   exists(select 1 from unnest(array['barcode','description','brand','category','sub_category']) k where jsonb_typeof(r->k) is distinct from 'string')) then
  raise exception using errcode='22023',message='Catalog fields must be strings';end if;
 if exists(select 1 from jsonb_to_recordset(p_rows) x(barcode text,description text,brand text,category text,sub_category text)
 where length(btrim(barcode)) not between 1 and 100 or length(btrim(description)) not between 1 and 500
 or length(btrim(brand)) not between 1 and 100 or length(btrim(category)) not between 1 and 160
 or length(btrim(sub_category)) not between 1 and 160) then raise exception using errcode='22023',message='Invalid catalog field length';end if;
 if exists(select 1 from jsonb_to_recordset(p_rows) x(barcode text) group by btrim(barcode) having count(*)>1)
 then raise exception using errcode='22023',message='Duplicate exact barcode';end if;
 select jsonb_agg(jsonb_build_object('barcode',btrim(barcode),'description',btrim(description),'brand',btrim(brand),'category',btrim(category),'sub_category',btrim(sub_category)) order by btrim(barcode))
 into clean_rows from jsonb_to_recordset(p_rows) x(barcode text,description text,brand text,category text,sub_category text);
 h:=sha256(convert_to(jsonb_build_array('ptg-reviewed-catalog-v1',btrim(p_source),clean_rows)::text,'UTF8'));
 perform pg_advisory_xact_lock(hashtextextended('ptg-catalog:'||p_actor::text||':'||encode(h,'hex'),0));
 select * into receipt from ptg_recovery_private.catalog_receipts where actor_id=p_actor and request_hash=h;
 if found then return jsonb_build_object('receiptId',receipt.receipt_id,'products',receipt.products,'committedAt',receipt.committed_at,'recovered',true);end if;
 insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
 select barcode,description,brand,category,sub_category,btrim(p_source),now(),now()
 from jsonb_to_recordset(clean_rows) x(barcode text,description text,brand text,category text,sub_category text) order by barcode
 on conflict(barcode) do update set description=excluded.description,brand=excluded.brand,category=excluded.category,
 sub_category=excluded.sub_category,source_file=excluded.source_file,imported_at=excluded.imported_at,updated_at=excluded.updated_at;
 insert into ptg_recovery_private.catalog_receipts(actor_id,request_hash,products) values(p_actor,h,n) returning * into receipt;
 insert into public.security_audit_logs(actor_user_id,branch_id,event_category,action,target_identifier,outcome,message,metadata)
 values(p_actor,null,'PRODUCT_MASTER','IMPORT',btrim(p_source),'SUCCESS','Reviewed catalog committed with durable receipt.',jsonb_build_object('receipt_id',receipt.receipt_id,'unique_valid',n));
 return jsonb_build_object('receiptId',receipt.receipt_id,'products',receipt.products,'committedAt',receipt.committed_at,'recovered',false);
end $fn$;
revoke all on function public.ptg_reviewed_catalog_receipt(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ptg_reviewed_catalog_receipt(uuid,uuid,text,jsonb) to service_role;
-- Read-only release preflight. Only the service-role Edge Function can call it.
create or replace function public.ptg_catalog_receipt_capability()
returns jsonb language sql stable security invoker set search_path='' as $fn$
 select jsonb_build_object('version',1,'receipt_parts',25)
$fn$;
revoke all on function public.ptg_catalog_receipt_capability() from public,anon,authenticated;
grant execute on function public.ptg_catalog_receipt_capability() to service_role;
commit;

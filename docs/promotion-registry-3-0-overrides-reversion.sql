-- Add branch exceptions and audited batch ownership. Staging first; no legacy record changes.
create table promotion_registry.branch_overrides (
 offer_id uuid not null references promotion_registry.offers(id) on delete restrict,
 branch_code text not null,
 mode text not null check(mode in ('include','exclude','price')),
 tag_price numeric check(tag_price between 0.01 and 9999999999.99 and tag_price=round(tag_price,2)),
 cash_price numeric check(cash_price between 0 and 9999999999.99 and cash_price=round(cash_price,2)),
 reason text not null check(length(btrim(reason)) between 1 and 1000),
 changed_by uuid not null,
 changed_at timestamptz not null default now(),
 primary key(offer_id,branch_code),
 check((mode='price' and (tag_price is not null or cash_price is not null)) or
       (mode<>'price' and tag_price is null and cash_price is null))
);
alter table promotion_registry.branch_overrides enable row level security;
revoke all on promotion_registry.branch_overrides from public,anon,authenticated;
grant select,insert,update,delete on promotion_registry.branch_overrides to service_role;

create function public.promotion_registry_set_override(p_actor uuid,p_offer uuid,p_branch text,p_mode text,p_tag numeric,p_cash numeric,p_reason text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_offer promotion_registry.offers%rowtype; v_before jsonb; v_after jsonb; v_memo promotion_registry.memos%rowtype;
begin
 perform promotion_registry.require_admin(p_actor);
 if not exists(select 1 from public.branches where branch_code=p_branch) or p_mode is null or p_mode not in ('include','exclude','price','inherit')
  or length(btrim(coalesce(p_reason,''))) not between 1 and 1000 then
   raise exception using errcode='22023',message='Valid branch, mode and documented reason required';
 end if;
 select * into v_offer from promotion_registry.offers where id=p_offer and revoked_at is null for update;
 if not found then raise exception using errcode='22023',message='Offer unavailable'; end if;
 select * into strict v_memo from promotion_registry.memos where id=v_offer.memo_id;
 if p_mode='price' and not promotion_registry.applicable(v_memo.applicability,v_memo.branch_codes,p_branch) then
  raise exception using errcode='22023',message='Price override requires an applicable branch';
 end if;
 if p_mode<>'price' and (p_tag is not null or p_cash is not null) then raise exception using errcode='22023',message='Prices require price mode'; end if;
 select to_jsonb(o) into v_before from promotion_registry.branch_overrides o where offer_id=p_offer and branch_code=p_branch;
 if p_mode='inherit' then
  delete from promotion_registry.branch_overrides where offer_id=p_offer and branch_code=p_branch;
 else
  insert into promotion_registry.branch_overrides(offer_id,branch_code,mode,tag_price,cash_price,reason,changed_by)
   values(p_offer,p_branch,p_mode,p_tag,p_cash,btrim(p_reason),p_actor)
  on conflict(offer_id,branch_code) do update set mode=excluded.mode,tag_price=excluded.tag_price,cash_price=excluded.cash_price,
   reason=excluded.reason,changed_by=excluded.changed_by,changed_at=now();
 end if;
 select to_jsonb(o) into v_after from promotion_registry.branch_overrides o where offer_id=p_offer and branch_code=p_branch;
 insert into promotion_registry.audit(memo_id,actor,action,details)
 values(v_offer.memo_id,p_actor,'override',jsonb_build_object('offer_id',p_offer,'branch_code',p_branch,'reason',p_reason,'before',v_before,'after',v_after));
 return jsonb_build_object('offer_id',p_offer,'branch_code',p_branch,'override',v_after);
end;$$;
revoke all on function public.promotion_registry_set_override(uuid,uuid,text,text,numeric,numeric,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_set_override(uuid,uuid,text,text,numeric,numeric,text) to service_role;

create or replace function public.promotion_registry_active_candidates(p_branch text,p_barcode text)
returns table(offer_id uuid,memo_id uuid,barcode text,valid_from date,valid_to date,tag_price numeric,cash_price numeric,source_page integer,source_file text,source_excerpt text,campaign text,restrictions text,installments jsonb,memo_srp numeric,description text,price_conflict boolean)
language sql stable security invoker set search_path='' as $$
 with active as (
 select o.id,o.memo_id,o.barcode,o.valid_from,o.valid_to,coalesce(x.tag_price,o.tag_price) tag_price,
 coalesce(x.cash_price,o.cash_price) cash_price,o.source_page,m.source_file,o.source_excerpt,m.campaign,o.restrictions,o.installments,o.memo_srp,o.description
 from promotion_registry.offers o join promotion_registry.memos m on m.id=o.memo_id
 left join promotion_registry.branch_overrides x on x.offer_id=o.id and x.branch_code=p_branch
 where o.revoked_at is null and o.barcode=p_barcode
   and (now() at time zone 'Asia/Manila')::date between o.valid_from and o.valid_to
   and coalesce(x.mode,'')<>'exclude'
   and (x.mode='include' or promotion_registry.applicable(m.applicability,m.branch_codes,p_branch))
   and exists(select 1 from public.branches b where b.branch_code=p_branch and b.status='ACTIVE' and b.operational_status='ON')
 ), conflicts as (
 select count(distinct jsonb_build_array(a.tag_price,a.cash_price,a.memo_srp,a.installments,a.restrictions))>1 as conflicting from active a
 )
 select a.id,a.memo_id,a.barcode,a.valid_from,a.valid_to,a.tag_price,a.cash_price,a.source_page,a.source_file,a.source_excerpt,a.campaign,a.restrictions,a.installments,a.memo_srp,a.description,c.conflicting
 from active a cross join conflicts c;
$$;

-- Provenance is assigned within the same transaction as the memo import, not inferred from timestamps.
alter table promotion_registry.offers add column created_in_batch uuid references promotion_registry.batches(id) on delete restrict;
create index registry_origin_batch_idx on promotion_registry.offers(created_in_batch) where created_in_batch is not null;
alter table promotion_registry.batches add column reverted_at timestamptz,add column reverted_by uuid;
alter table promotion_registry.batches add constraint registry_batch_reversion_pair check((reverted_at is null)=(reverted_by is null));
alter table promotion_registry.batch_events drop constraint batch_events_action_check;
alter table promotion_registry.batch_events add constraint batch_events_action_check check(action in ('create','process','cancel','resume','revert'));
create function promotion_registry.stamp_batch_origin()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 new.created_in_batch:=nullif(current_setting('promotion_registry.batch_id',true),'')::uuid;
 return new;
end;$$;
revoke all on function promotion_registry.stamp_batch_origin() from public,anon,authenticated;
create trigger registry_offer_origin before insert on promotion_registry.offers for each row execute function promotion_registry.stamp_batch_origin();

alter function public.promotion_registry_process_memo(uuid,uuid,text) set schema promotion_registry;
create function public.promotion_registry_process_memo(p_actor uuid,p_batch uuid,p_digest text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_result jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 perform 1 from promotion_registry.batches where id=p_batch and reverted_at is null for update;
 if not found then raise exception using errcode='22023',message='Batch unavailable or reverted'; end if;
 perform set_config('promotion_registry.batch_id',p_batch::text,true);
 v_result:=promotion_registry.promotion_registry_process_memo(p_actor,p_batch,p_digest);
 perform set_config('promotion_registry.batch_id','',true);
 return v_result;
end;$$;
revoke all on function public.promotion_registry_process_memo(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_process_memo(uuid,uuid,text) to service_role;

-- Reversion deliberately refuses when another successful batch used the same source PDF,
-- or an exception has been authorized for an offer. A later consumer must also register
-- historical references before enabling this endpoint in production.
create function public.promotion_registry_revert_batch(p_actor uuid,p_batch uuid,p_reason text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_batch promotion_registry.batches%rowtype; v_digest text; v_count integer;
begin
 perform promotion_registry.require_admin(p_actor);
 if length(btrim(coalesce(p_reason,''))) not between 1 and 1000 then raise exception using errcode='22023',message='Reversion reason required'; end if;
 select * into v_batch from promotion_registry.batches where id=p_batch for update;
 if not found then raise exception using errcode='22023',message='Batch not found'; end if;
 if v_batch.reverted_at is not null then return jsonb_build_object('batch_id',p_batch,'already_reverted',true,'revoked',0); end if;
 for v_digest in select file_digest from promotion_registry.jobs where batch_id=p_batch order by file_digest loop
  perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||v_digest,0));
 end loop;
 if exists(select 1 from promotion_registry.jobs own join promotion_registry.jobs other using(file_digest)
   join promotion_registry.batches b on b.id=other.batch_id where own.batch_id=p_batch and other.batch_id<>p_batch
   and other.state in ('imported','already_imported') and b.reverted_at is null) then
  raise exception using errcode='22023',message='A different batch also confirmed this source. Manual review required.';
 end if;
 perform 1 from promotion_registry.offers where created_in_batch=p_batch for update;
 if exists(select 1 from promotion_registry.branch_overrides x join promotion_registry.offers o on o.id=x.offer_id where o.created_in_batch=p_batch) then
  raise exception using errcode='22023',message='Branch exceptions exist. Manual review required.';
 end if;
 update promotion_registry.offers set revoked_at=now(),revoked_by=p_actor where created_in_batch=p_batch and revoked_at is null;
 get diagnostics v_count=row_count;
 update promotion_registry.batches set reverted_at=now(),reverted_by=p_actor,cancelled_at=coalesce(cancelled_at,now()),cancelled_by=coalesce(cancelled_by,p_actor) where id=p_batch;
 insert into promotion_registry.batch_events(batch_id,actor,action,details)
 values(p_batch,p_actor,'revert',jsonb_build_object('reason',p_reason,'revoked',v_count));
 insert into promotion_registry.audit(memo_id,actor,action,details)
 select distinct o.memo_id,p_actor,'revert',jsonb_build_object('batch_id',p_batch,'reason',p_reason) from promotion_registry.offers o where created_in_batch=p_batch;
 return jsonb_build_object('batch_id',p_batch,'already_reverted',false,'revoked',v_count);
end;$$;
revoke all on function public.promotion_registry_revert_batch(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_revert_batch(uuid,uuid,text) to service_role;

-- A reverted batch cannot be resumed.
alter function public.promotion_registry_control_batch(uuid,uuid,text) set schema promotion_registry;
create function public.promotion_registry_control_batch(p_actor uuid,p_batch uuid,p_action text)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
 perform promotion_registry.require_admin(p_actor);
 perform 1 from promotion_registry.batches where id=p_batch and reverted_at is null for update;
 if not found then raise exception using errcode='22023',message='Batch unavailable or reverted'; end if;
 return promotion_registry.promotion_registry_control_batch(p_actor,p_batch,p_action);
end;$$;
revoke all on function public.promotion_registry_control_batch(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_control_batch(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';

-- Central Sales Tracker sale authorizations. No production cutover or historical rewrite.
-- The caller is a trusted, server-only bridge that verifies Sales Tracker identity
-- and canonical branch mapping. Never expose this RPC to a browser role.
create table promotion_registry.sale_authorizations (
 id uuid primary key,
 offer_id uuid not null references promotion_registry.offers(id) on delete restrict,
 sales_actor uuid not null,
 branch_code text not null,
 sold_on date not null,
 candidate_snapshot jsonb not null check(jsonb_typeof(candidate_snapshot)='object'),
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 issued_at timestamptz not null default now(),
 expires_at timestamptz not null,
 check(expires_at>issued_at)
);
create index registry_sale_authorization_offer_idx on promotion_registry.sale_authorizations(offer_id);
alter table promotion_registry.sale_authorizations enable row level security;
revoke all on promotion_registry.sale_authorizations from public,anon,authenticated;
grant select,insert on promotion_registry.sale_authorizations to service_role;

-- A reservation pins an offer forever until a separately audited reconciliation
-- proves a ticket was not redeemed. No timeout-based deletion or release: the
-- remote sale may have committed even when its response was lost.
create function promotion_registry.guard_sale_authorized_revocation()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.revoked_at is null and new.revoked_at is not null and exists(
   select 1 from promotion_registry.sale_authorizations a where a.offer_id=old.id) then
  raise exception using errcode='22023',message='A Sales Tracker authorization references this offer. Verify historical references before reversion.';
 end if;
 return new;
end;$$;
revoke all on function promotion_registry.guard_sale_authorized_revocation() from public,anon,authenticated;
create trigger registry_guard_sale_authorization before update of revoked_at on promotion_registry.offers
 for each row execute function promotion_registry.guard_sale_authorized_revocation();

create function public.promotion_registry_authorize_sale(p_ticket uuid,p_actor uuid,p_branch text,p_offer uuid,p_barcode text,p_sold_on date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_offer promotion_registry.offers%rowtype; v_memo promotion_registry.memos%rowtype;
 v_candidate record; v_saved promotion_registry.sale_authorizations%rowtype;
begin
 if p_ticket is null or p_actor is null or p_offer is null or p_sold_on is distinct from (now() at time zone 'Asia/Manila')::date
   or length(btrim(coalesce(p_barcode,''))) not between 1 and 80 then
  raise exception using errcode='22023',message='A current Manila-date sale and verified source identity are required';
 end if;
 -- Serialize with revocation and branch override for this offer.
 select * into v_offer from promotion_registry.offers where id=p_offer for update;
 if not found or v_offer.barcode is distinct from p_barcode then
  raise exception using errcode='22023',message='Exact source offer unavailable';
 end if;
 select * into strict v_memo from promotion_registry.memos where id=v_offer.memo_id;
 select * into v_saved from promotion_registry.sale_authorizations where id=p_ticket;
 if found then
  if (v_saved.offer_id,v_saved.sales_actor,v_saved.branch_code,v_saved.sold_on)
    is distinct from (p_offer,p_actor,p_branch,p_sold_on) or v_saved.expires_at<=now() then
   raise exception using errcode='22023',message='Authorization identity differs or has expired';
  end if;
 else
  select * into v_candidate from public.promotion_registry_active_candidates(p_branch,p_barcode) c
   where c.offer_id=p_offer and not c.price_conflict;
  if not found or v_candidate.tag_price is null or v_candidate.tag_price<=0 then
   raise exception using errcode='22023',message='No unambiguous current Tag This offer';
  end if;
  insert into promotion_registry.sale_authorizations(id,offer_id,sales_actor,branch_code,sold_on,candidate_snapshot,source_digest,expires_at)
   values(p_ticket,p_offer,p_actor,p_branch,p_sold_on,to_jsonb(v_candidate),v_memo.file_digest,now()+interval '2 minutes')
   returning * into v_saved;
 end if;
 return jsonb_build_object('ticket_id',v_saved.id,'actor_id',v_saved.sales_actor,'branch_code',v_saved.branch_code,
   'sold_on',v_saved.sold_on,'issued_at',v_saved.issued_at,'expires_at',v_saved.expires_at,'source_digest',v_saved.source_digest,
   'candidate',v_saved.candidate_snapshot);
end;$$;
revoke all on function public.promotion_registry_authorize_sale(uuid,uuid,text,uuid,text,date) from public,anon,authenticated;
grant execute on function public.promotion_registry_authorize_sale(uuid,uuid,text,uuid,text,date) to service_role;
notify pgrst,'reload schema';

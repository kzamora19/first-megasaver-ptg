-- Explicit marketing price authorization; independent of Tag This and cash.
-- No public posting or automatic approval. Only an authenticated System Admin
-- via the protected Edge gateway may authorize or retire an advertising amount.
create table promotion_registry.marketing_approvals (
 id uuid primary key default gen_random_uuid(),
 offer_id uuid not null references promotion_registry.offers(id) on delete restrict,
 branch_code text not null,
 advertised_price numeric not null check(advertised_price between 0.01 and 9999999999.99 and advertised_price=round(advertised_price,2)),
 evidence text not null check(length(btrim(evidence)) between 1 and 1000),
 candidate_snapshot jsonb not null,
 approved_by uuid not null,
 approved_at timestamptz not null default now(),
 revoked_at timestamptz,
 revoked_by uuid,
 check((revoked_at is null)=(revoked_by is null))
);
create unique index marketing_approval_current on promotion_registry.marketing_approvals(offer_id,branch_code) where revoked_at is null;
alter table promotion_registry.marketing_approvals enable row level security;
revoke all on promotion_registry.marketing_approvals from public,anon,authenticated;
grant select,insert,update on promotion_registry.marketing_approvals to service_role;

create function public.promotion_registry_marketing_approve(p_actor uuid,p_offer uuid,p_branch text,p_price numeric,p_evidence text,p_action text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_barcode text; v_candidate jsonb; v_id uuid;
begin
 perform promotion_registry.require_admin(p_actor);
 if length(btrim(coalesce(p_evidence,''))) not between 1 and 1000 or p_action not in ('approve','revoke') then
   raise exception using errcode='22023',message='Documented authorization or retirement reason required';
 end if;
 select barcode into v_barcode from promotion_registry.offers where id=p_offer for update;
 if not found or not exists(select 1 from public.branches where branch_code=p_branch and status='ACTIVE' and operational_status='ON') then
   raise exception using errcode='22023',message='Offer or branch unavailable';
 end if;
 if p_action='approve' then
   if p_price is null or p_price not between 0.01 and 9999999999.99 or p_price<>round(p_price,2) then
     raise exception using errcode='22023',message='Valid independently authorized advertising amount required';
   end if;
   select to_jsonb(c) into v_candidate from public.promotion_registry_active_candidates(p_branch,v_barcode) c where c.offer_id=p_offer and not c.price_conflict;
   if v_candidate is null then raise exception using errcode='22023',message='Offer is not active and unambiguous for this branch'; end if;
 end if;
 update promotion_registry.marketing_approvals set revoked_at=now(),revoked_by=p_actor where offer_id=p_offer and branch_code=p_branch and revoked_at is null;
 if p_action='approve' then
   insert into promotion_registry.marketing_approvals(offer_id,branch_code,advertised_price,evidence,candidate_snapshot,approved_by)
    values(p_offer,p_branch,p_price,btrim(p_evidence),v_candidate,p_actor) returning id into v_id;
 end if;
 insert into promotion_registry.audit(memo_id,actor,action,details)
 select o.memo_id,p_actor,'metadata',jsonb_build_object('event','marketing-'||p_action,'offer_id',p_offer,'branch_code',p_branch,'approval_id',v_id,'price',p_price,'evidence',p_evidence)
 from promotion_registry.offers o where id=p_offer;
 return jsonb_build_object('approval_id',v_id,'action',p_action);
end;$$;
revoke all on function public.promotion_registry_marketing_approve(uuid,uuid,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_marketing_approve(uuid,uuid,text,numeric,text,text) to service_role;

-- The approval is usable only if the exact current candidate remains unchanged.
-- The internal evidence and private cash or source text never leave this RPC.
create function public.promotion_registry_marketing_candidates(p_branch text,p_barcode text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('offer_id',c.offer_id,'memo_id',c.memo_id,'barcode',c.barcode,
 'description',c.description,'campaign',c.campaign,'valid_from',c.valid_from,'valid_to',c.valid_to,
 'tag_price',c.tag_price,'memo_srp',c.memo_srp,'source_file',c.source_file,'source_page',c.source_page,
 'price_conflict',c.price_conflict,'approval_id',a.id,'advertised_price',a.advertised_price)
 order by c.valid_to,c.offer_id),'[]'::jsonb)
 from public.promotion_registry_active_candidates(p_branch,p_barcode) c
 left join promotion_registry.marketing_approvals a on a.offer_id=c.offer_id and a.branch_code=p_branch
 and a.revoked_at is null and not c.price_conflict and a.candidate_snapshot=to_jsonb(c)
$$;
revoke all on function public.promotion_registry_marketing_candidates(text,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_marketing_candidates(text,text) to service_role;
notify pgrst,'reload schema';
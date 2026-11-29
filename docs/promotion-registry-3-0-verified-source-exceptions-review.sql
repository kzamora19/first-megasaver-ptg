-- Legacy PTG identity hashes the file digest and exact period, not just the file.
create or replace function public.promotion_registry_reconciliation(p_actor uuid,p_offset int default 0)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_result jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 if p_offset is null or p_offset not between 0 and 50000 then raise exception using errcode='22023',message='Invalid offset'; end if;
 with legacy as (
 select m.id,m.memo_id,m.source_file,m.period,m.product_count,c.campaign,
 (select count(*) from public.memo_products p where p.memo_id=m.id) as actual_rows
 from public.price_memos m left join public.ptg_memo_campaigns c on c.memo_number=m.memo_id
 where m.memo_id ~ '^PDF-[0-9a-f]{64}$'
 order by m.memo_id,m.id offset p_offset limit 51
 ), comparison as (
 select l.*,r.id registry_memo_id,r.campaign registry_campaign,
 (select count(*) from promotion_registry.offers o where o.memo_id=r.id and o.revoked_at is null and o.valid_from::text||' to '||o.valid_to::text=l.period) registry_rows,
 case when v.memo_id is not null and v.verified_count=l.actual_rows and v.verified_count=(select count(*) from promotion_registry.offers o where o.memo_id=r.id and o.revoked_at is null) then case when v.source_exceptions>0 then 'VERIFIED MIGRATION — SOURCE EXCEPTIONS' else 'VERIFIED MIGRATION' end when v.memo_id is not null then 'VERIFIED MIGRATION — REVIEW CHANGES' when r.id is null then 'SOURCE PDF REQUIRED' else 'COMPARE SOURCE ROWS' end status,
 v.verified_count,v.printed_count,v.migrated_at,v.verified_row_hash,v.proof_kind,v.source_exceptions,
 coalesce((select jsonb_agg(jsonb_build_object('source_page',e.source_page,'barcode',e.barcode,'description',e.description,'remarks',e.remarks,'months',e.months,'amount',e.amount,'printed_repeats',e.printed_repeats,'reason',e.reason) order by e.source_page,e.barcode,e.id) from promotion_registry.legacy_source_exceptions e where e.memo_id=r.id),'[]'::jsonb) as exception_details
 from legacy l left join promotion_registry.memos r on 'PDF-'||encode(sha256(convert_to(r.file_digest||'|'||l.period,'UTF8')),'hex')=l.memo_id
 left join promotion_registry.legacy_migration_receipts v on v.memo_id=r.id
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(comparison) order by memo_id,id),'[]'::jsonb)) into v_result from comparison;
 return v_result;
end;$$;
revoke all on function public.promotion_registry_reconciliation(uuid,int) from public,anon,authenticated;
grant execute on function public.promotion_registry_reconciliation(uuid,int) to service_role;
notify pgrst,'reload schema';
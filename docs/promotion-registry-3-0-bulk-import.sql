create or replace function public.promotion_registry_import_memo(p_actor uuid,p_digest text,p_file text,p_number text,p_campaign text,p_scope text,p_codes text[],p_offers jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_memo promotion_registry.memos%rowtype;
 v_rows jsonb;
 v_added int:=0; v_skipped int:=0;
 v_codes text[]; v_name text;
begin
 if not exists(select 1 from public.user_profiles where id=p_actor and role_key='SYSTEM_ADMIN' and is_active and not must_change_password) then
   raise exception using errcode='42501',message='Active System Admin required';
 end if;
 if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or p_offers is null or jsonb_typeof(p_offers)<>'array' then
   raise exception using errcode='22023',message='Invalid PDF or offers';
 end if;
 if jsonb_array_length(p_offers) not between 1 and 3000 then
   raise exception using errcode='22023',message='Provide 1–3000 reviewed offers per memo';
 end if;
 if p_scope is null or p_scope not in ('all','selected','specific') or p_codes is null or
    exists(select 1 from unnest(p_codes) c where c is null or not exists(select 1 from public.branches b where b.branch_code=c)) then
   raise exception using errcode='22023',message='Unknown promotion applicability or branch';
 end if;
 select coalesce(array_agg(distinct c order by c),'{}') into v_codes from unnest(p_codes) c;
 v_name:=upper(btrim(regexp_replace(coalesce(p_campaign,''),'[[:space:]]+',' ','g')));
 perform pg_advisory_xact_lock(hashtextextended('promotion-registry|'||p_digest,0));
 insert into promotion_registry.memos(file_digest,source_file,memo_number,campaign,applicability,branch_codes,created_by)
 values(p_digest,p_file,coalesce(p_number,''),v_name,p_scope,v_codes,p_actor)
 on conflict(file_digest) do nothing;
 select * into strict v_memo from promotion_registry.memos where file_digest=p_digest;
 if (v_memo.memo_number,v_memo.campaign,v_memo.applicability,v_memo.branch_codes)
   is distinct from (coalesce(p_number,''),v_name,p_scope,v_codes) then
   raise exception using errcode='22023',message='Existing memo metadata differs; review before retry';
 end if;
 -- Normalize source fields once; only this projection can be persisted.
 select coalesce(jsonb_agg(distinct jsonb_build_object(
   'source_key',r.source_key,'barcode',r.barcode,'description',r.description,
   'brand',coalesce(r.brand,''),'category',coalesce(r.category,''),
   'valid_from',r.valid_from,'valid_to',r.valid_to,'source_page',r.source_page,'source_excerpt',r.source_excerpt,
   'memo_srp',r.memo_srp,'cash_price',r.cash_price,'tag_price',r.tag_price,
   'installments',coalesce(r.installments,'[]'::jsonb),'restrictions',coalesce(r.restrictions,''))), '[]'::jsonb)
 into v_rows from jsonb_populate_recordset(null::promotion_registry.offers,p_offers) r;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,v_rows) r
   where r.source_key is null or r.source_key !~ '^[0-9a-f]{64}$' or r.barcode is null
      or jsonb_typeof(r.installments)<>'array') then
   raise exception using errcode='22023',message='Invalid source identity or installments';
 end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,v_rows) r
   where r.tag_price is null and r.cash_price is null and jsonb_array_length(r.installments)=0) then
   raise exception using errcode='22023',message='No source promotional price';
 end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,v_rows) r
   cross join lateral jsonb_array_elements(r.installments) t
   where jsonb_typeof(t)<>'object' or not coalesce((t->>'months')::numeric between 1 and 120 and
     (t->>'months')::numeric=trunc((t->>'months')::numeric),false)
     or not coalesce(t->>'basis' in ('monthly','total'),false)
     or not coalesce((t->>'amount')::numeric between 0.01 and 9999999999.99 and
       (t->>'amount')::numeric=round((t->>'amount')::numeric,2),false)) then
   raise exception using errcode='22023',message='Invalid printed installment term';
 end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,v_rows) r group by r.source_key having count(*)>1) then
   raise exception using errcode='22023',message='Conflicting source identities within one memo';
 end if;
 if exists(select 1 from jsonb_populate_recordset(null::promotion_registry.offers,v_rows) r
   join promotion_registry.offers e on e.memo_id=v_memo.id and e.source_key=r.source_key
   where e.revoked_at is not null or
     (e.barcode,e.description,e.brand,e.category,e.valid_from,e.valid_to,e.source_page,e.source_excerpt,e.memo_srp,e.cash_price,e.tag_price,e.installments,e.restrictions)
     is distinct from
     (r.barcode,r.description,r.brand,r.category,r.valid_from,r.valid_to,r.source_page,r.source_excerpt,r.memo_srp,r.cash_price,r.tag_price,r.installments,r.restrictions)) then
   raise exception using errcode='22023',message='Conflicting or revoked offer identity; review required';
 end if;
 -- One set-based insert under the memo advisory lock, instead of one insert per offer.
 insert into promotion_registry.offers(memo_id,source_key,barcode,description,brand,category,valid_from,valid_to,source_page,source_excerpt,memo_srp,cash_price,tag_price,installments,restrictions,created_by)
 select v_memo.id,r.source_key,r.barcode,r.description,r.brand,r.category,r.valid_from,r.valid_to,r.source_page,r.source_excerpt,r.memo_srp,r.cash_price,r.tag_price,r.installments,r.restrictions,p_actor
 from jsonb_populate_recordset(null::promotion_registry.offers,v_rows) r
 where not exists(select 1 from promotion_registry.offers e where e.memo_id=v_memo.id and e.source_key=r.source_key);
 get diagnostics v_added=row_count;
 v_skipped:=jsonb_array_length(p_offers)-v_added;
 insert into promotion_registry.audit(memo_id,actor,action,details)
 values(v_memo.id,p_actor,case when v_added=0 then 'retry' else 'import' end,jsonb_build_object('added',v_added,'skipped',v_skipped));
 return jsonb_build_object('memo_id',v_memo.id,'added',v_added,'skipped',v_skipped);
end;$$;

notify pgrst,'reload schema';

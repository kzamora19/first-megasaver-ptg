create or replace function public.promotion_registry_batch_status(p_actor uuid,p_batch uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_result jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 select jsonb_build_object('batch_id',b.id,'cancelled',b.cancelled_at is not null,'reverted',b.reverted_at is not null,
  'total',count(j.file_digest),'completed',count(*) filter(where j.state in ('imported','already_imported')),
  'failed',count(*) filter(where j.state='failed'),'remaining',count(*) filter(where j.state='ready'),
  'jobs',coalesce(jsonb_agg(jsonb_build_object('file_digest',j.file_digest,'filename',j.payload->>'file',
   'memo_number',j.payload->>'memo_number','campaign',j.payload->>'campaign','product_count',jsonb_array_length(j.payload->'offers'),
   'valid_from',(select min(o->>'valid_from') from jsonb_array_elements(j.payload->'offers') o),
   'valid_to',(select max(o->>'valid_to') from jsonb_array_elements(j.payload->'offers') o),
   'exceptions',coalesce(j.payload->'exceptions','[]'::jsonb),
   'source_count',coalesce(j.payload->'source_count',to_jsonb(jsonb_array_length(j.payload->'offers'))),
   'applicability',j.payload->>'applicability','branch_codes',j.payload->'branch_codes',
   'state',case when b.reverted_at is not null then 'reverted' when b.cancelled_at is not null and j.state='ready' then 'cancelled' else j.state end,
   'attempts',j.attempts,'result',j.result,'error_code',j.error_code,'error_message',j.error_message)
   order by j.sequence_no) filter(where j.file_digest is not null),'[]'::jsonb))
 into v_result from promotion_registry.batches b left join promotion_registry.jobs j on j.batch_id=b.id where b.id=p_batch group by b.id;
 if v_result is null then raise exception using errcode='22023',message='Batch not found'; end if;
 return v_result;
end;$$;


notify pgrst,'reload schema';

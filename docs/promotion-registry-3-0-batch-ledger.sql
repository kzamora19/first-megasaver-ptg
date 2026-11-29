-- Promotion PDF 3.0: persistent batch ledger. Run after foundation in PTG authority/staging only.
create table promotion_registry.batches (
 id uuid primary key,
 created_by uuid not null,
 created_at timestamptz not null default now(),
 cancelled_at timestamptz,
 cancelled_by uuid,
 check((cancelled_at is null)=(cancelled_by is null))
);
create table promotion_registry.jobs (
 batch_id uuid not null references promotion_registry.batches(id) on delete restrict,
 file_digest text not null check(file_digest ~ '^[0-9a-f]{64}$'),
 sequence_no integer not null check(sequence_no>0),
 payload jsonb not null check(jsonb_typeof(payload)='object'),
 state text not null default 'ready' check(state in ('ready','imported','already_imported','failed')),
 attempts integer not null default 0 check(attempts>=0),
 result jsonb,
 error_code text,
 error_message text,
 completed_at timestamptz,
 primary key(batch_id,file_digest),
 unique(batch_id,sequence_no)
);
create table promotion_registry.batch_events (
 id bigint generated always as identity primary key,
 batch_id uuid not null references promotion_registry.batches(id) on delete restrict,
 actor uuid not null,
 action text not null check(action in ('create','process','cancel','resume')),
 details jsonb not null default '{}',
 created_at timestamptz not null default now()
);
alter table promotion_registry.batches enable row level security;
alter table promotion_registry.jobs enable row level security;
alter table promotion_registry.batch_events enable row level security;
revoke all on promotion_registry.batches,promotion_registry.jobs,promotion_registry.batch_events from public,anon,authenticated;
grant select,insert,update on promotion_registry.batches,promotion_registry.jobs to service_role;
grant select,insert on promotion_registry.batch_events to service_role;
grant usage,select on sequence promotion_registry.batch_events_id_seq to service_role;

create function promotion_registry.require_admin(p_actor uuid)
returns void language plpgsql stable security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.user_profiles where id=p_actor and role_key='SYSTEM_ADMIN' and is_active and not must_change_password) then
  raise exception using errcode='42501',message='Active System Admin required';
 end if;
end;$$;
revoke all on function promotion_registry.require_admin(uuid) from public,anon,authenticated;
grant execute on function promotion_registry.require_admin(uuid) to service_role;

create function public.promotion_registry_batch_status(p_actor uuid,p_batch uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_result jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 select jsonb_build_object('batch_id',b.id,'cancelled',b.cancelled_at is not null,
  'total',count(j.file_digest),'completed',count(*) filter(where j.state in ('imported','already_imported')),
  'failed',count(*) filter(where j.state='failed'),'remaining',count(*) filter(where j.state='ready'),
  'jobs',coalesce(jsonb_agg(jsonb_build_object('file_digest',j.file_digest,'filename',j.payload->>'file',
   'memo_number',j.payload->>'memo_number','campaign',j.payload->>'campaign','product_count',jsonb_array_length(j.payload->'offers'),
   'state',case when b.cancelled_at is not null and j.state='ready' then 'cancelled' else j.state end,
   'attempts',j.attempts,'result',j.result,'error_code',j.error_code,'error_message',j.error_message)
   order by j.sequence_no) filter(where j.file_digest is not null),'[]'::jsonb))
 into v_result from promotion_registry.batches b left join promotion_registry.jobs j on j.batch_id=b.id where b.id=p_batch group by b.id;
 if v_result is null then raise exception using errcode='22023',message='Batch not found'; end if;
 return v_result;
end;$$;

-- The client generates and retains the batch UUID. Repeating the exact manifest returns the same job set.
create function public.promotion_registry_create_batch(p_actor uuid,p_batch uuid,p_memos jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_job jsonb; v_no integer:=0; v_existing jsonb;
begin
 perform promotion_registry.require_admin(p_actor);
 if p_batch is null or p_memos is null or jsonb_typeof(p_memos)<>'array' then raise exception using errcode='22023',message='Invalid batch'; end if;
 if jsonb_array_length(p_memos) not between 1 and 250 then raise exception using errcode='22023',message='Provide 1–250 memos'; end if;
 perform pg_advisory_xact_lock(hashtextextended('promotion-batch|'||p_batch::text,0));
 if exists(select 1 from promotion_registry.batches where id=p_batch) then
  select jsonb_agg(payload order by sequence_no) into v_existing from promotion_registry.jobs where batch_id=p_batch;
  if v_existing is distinct from p_memos then raise exception using errcode='22023',message='Batch identifier already has a different manifest'; end if;
  return public.promotion_registry_batch_status(p_actor,p_batch);
 end if;
 insert into promotion_registry.batches(id,created_by) values(p_batch,p_actor);
 for v_job in select value from jsonb_array_elements(p_memos) loop
  if jsonb_typeof(v_job)<>'object' or not coalesce(v_job->>'file_digest' ~ '^[0-9a-f]{64}$',false)
   or not coalesce(jsonb_typeof(v_job->'offers')='array',false)
   or not coalesce(jsonb_typeof(v_job->'branch_codes')='array',false)
   or nullif(btrim(v_job->>'file'),'') is null
   or not coalesce(v_job->>'applicability' in ('all','selected','specific'),false) then
   raise exception using errcode='22023',message='Invalid memo manifest';
  end if;
  if jsonb_array_length(v_job->'offers') not between 1 and 3000 then raise exception using errcode='22023',message='Invalid product count'; end if;
  v_no:=v_no+1;
  insert into promotion_registry.jobs(batch_id,file_digest,sequence_no,payload) values(p_batch,v_job->>'file_digest',v_no,v_job);
 end loop;
 insert into promotion_registry.batch_events(batch_id,actor,action,details) values(p_batch,p_actor,'create',jsonb_build_object('memos',v_no));
 return public.promotion_registry_batch_status(p_actor,p_batch);
end;$$;

-- Exactly one memo per call. A repeated successful call reads its committed receipt.
-- Database error rolls back the inner memo transaction and persists a failure receipt.
create function public.promotion_registry_process_memo(p_actor uuid,p_batch uuid,p_digest text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_batch promotion_registry.batches%rowtype; v_job promotion_registry.jobs%rowtype;
 v_result jsonb; v_state text; v_code text; v_message text;
begin
 perform promotion_registry.require_admin(p_actor);
 select * into v_batch from promotion_registry.batches where id=p_batch for update;
 if not found then raise exception using errcode='22023',message='Batch not found'; end if;
 select * into v_job from promotion_registry.jobs where batch_id=p_batch and file_digest=p_digest;
 if not found then raise exception using errcode='22023',message='Memo not found'; end if;
 if v_batch.cancelled_at is not null or v_job.state<>'ready' then return public.promotion_registry_batch_status(p_actor,p_batch); end if;
 begin
  v_result:=public.promotion_registry_import_memo(p_actor,p_digest,v_job.payload->>'file',
   v_job.payload->>'memo_number',v_job.payload->>'campaign',v_job.payload->>'applicability',
   array(select jsonb_array_elements_text(v_job.payload->'branch_codes')),v_job.payload->'offers');
  v_state:=case when (v_result->>'added')::int=0 then 'already_imported' else 'imported' end;
 exception when others then
  v_state:='failed'; v_code:=sqlstate; v_result:=null;
  v_message:=case when sqlstate='22023' then left(sqlerrm,300)
   when sqlstate='42501' then 'Authorization failed'
   else 'Memo transaction failed. Review validated source data and server logs.' end;
 end;
 update promotion_registry.jobs set state=v_state,attempts=attempts+1,result=v_result,error_code=v_code,error_message=v_message,completed_at=now()
 where batch_id=p_batch and file_digest=p_digest;
 insert into promotion_registry.batch_events(batch_id,actor,action,details) values(p_batch,p_actor,'process',
   jsonb_build_object('file_digest',p_digest,'state',v_state,'error_code',v_code));
 return public.promotion_registry_batch_status(p_actor,p_batch);
end;$$;

-- Cancellation waits for any in-flight memo transaction, and leaves completed receipts unchanged.
create function public.promotion_registry_control_batch(p_actor uuid,p_batch uuid,p_action text)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
 perform promotion_registry.require_admin(p_actor);
 perform 1 from promotion_registry.batches where id=p_batch for update;
 if not found then raise exception using errcode='22023',message='Batch not found'; end if;
 if p_action='cancel' then
  update promotion_registry.batches set cancelled_at=now(),cancelled_by=p_actor where id=p_batch and cancelled_at is null;
 elsif p_action='resume' then
  update promotion_registry.batches set cancelled_at=null,cancelled_by=null where id=p_batch;
  update promotion_registry.jobs set state='ready',error_code=null,error_message=null,completed_at=null
   where batch_id=p_batch and state='failed';
 else raise exception using errcode='22023',message='Invalid batch action'; end if;
 insert into promotion_registry.batch_events(batch_id,actor,action) values(p_batch,p_actor,p_action);
 return public.promotion_registry_batch_status(p_actor,p_batch);
end;$$;
revoke all on function public.promotion_registry_batch_status(uuid,uuid),public.promotion_registry_create_batch(uuid,uuid,jsonb),
 public.promotion_registry_process_memo(uuid,uuid,text),public.promotion_registry_control_batch(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.promotion_registry_batch_status(uuid,uuid),public.promotion_registry_create_batch(uuid,uuid,jsonb),
 public.promotion_registry_process_memo(uuid,uuid,text),public.promotion_registry_control_batch(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';

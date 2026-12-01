-- Dedicated reusable MegaPost design library; no direct browser grants.
create table if not exists megapost.templates (
 id uuid primary key default gen_random_uuid(),
 library_scope text not null check(library_scope in ('branch','company')),
 branch_code text,
 owner_id uuid not null references public.user_profiles(id),
 title text not null check(length(btrim(title)) between 1 and 80),
 revision integer not null default 1 check(revision>0),
 document jsonb not null check(jsonb_typeof(document)='object' and octet_length(document::text)<=3145728),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check((library_scope='company' and branch_code is null) or (library_scope='branch' and branch_code is not null))
);
create index if not exists megapost_template_scope on megapost.templates(library_scope,branch_code,updated_at desc);
alter table megapost.templates enable row level security;
revoke all on megapost.templates from public,anon,authenticated;
grant select,insert,update,delete on megapost.templates to service_role;

create or replace function public.megapost_template_action(p_actor uuid,p_branch text,p_action text,p_id uuid default null,p_scope text default null,p_title text default null,p_revision integer default null,p_document jsonb default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.user_profiles%rowtype; t megapost.templates%rowtype; result jsonb; target_branch text; allowed_edit boolean;
begin
 a:=megapost.member(p_actor,p_branch);
 if p_action='list' then
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',title,'scope',library_scope,'revision',revision,'can_edit',case when library_scope='company' then a.role_key='SYSTEM_ADMIN' else owner_id=p_actor or a.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN') end) order by updated_at desc),'[]'::jsonb)
  into result from megapost.templates where library_scope='company' or (library_scope='branch' and branch_code=p_branch);
  return result;
 end if;
 if p_action in ('get','delete','save') and p_id is not null then
  select * into t from megapost.templates where id=p_id and (library_scope='company' or (library_scope='branch' and branch_code=p_branch)) for update;
  if not found then raise exception using errcode='42501',message='Template is unavailable for this branch';end if;
  allowed_edit:=case when t.library_scope='company' then a.role_key='SYSTEM_ADMIN' else t.owner_id=p_actor or a.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN') end;
  if p_action='get' then return jsonb_build_object('id',t.id,'name',t.title,'scope',t.library_scope,'revision',t.revision,'can_edit',allowed_edit,'document',t.document);end if;
  if not allowed_edit then raise exception using errcode='42501',message='Template is read-only';end if;
  if t.revision is distinct from p_revision then raise exception using errcode='22023',message='Template changed. Refresh the library first.';end if;
  if p_action='delete' then delete from megapost.templates where id=t.id;return jsonb_build_object('deleted',true);end if;
  if t.library_scope is distinct from p_scope then raise exception using errcode='22023',message='Template scope cannot be changed';end if;
 end if;
 if p_action<>'save' then raise exception using errcode='22023',message='Unknown template action';end if;
 if p_scope is null or p_scope not in ('branch','company') or (p_scope='company' and a.role_key<>'SYSTEM_ADMIN') then raise exception using errcode='42501',message='Company template publication requires System Admin access';end if;
 target_branch:=case when p_scope='branch' then p_branch else null end;
 if length(btrim(coalesce(p_title,''))) not between 1 and 80 or jsonb_typeof(p_document) is distinct from 'object' or p_document->>'version' is distinct from '1' or jsonb_typeof(p_document->'design') is distinct from 'object' or octet_length(p_document::text)>3145728
  or (p_document - array['version','id','name','baseTemplate','layout','customSize','design']) <> '{}'::jsonb
  or ((p_document->'design') - array['backgroundArtwork','customTemplateId','photoBackdrop','logoTreatment','priceStyle','copies','groups','backgroundMode','order','layerOptions','layers','headline','subtitle','font','ink','accent','background','effect','wordart','wordartColor','wordartX','wordartY']) <> '{}'::jsonb
  or (p_document->'design' ? 'backgroundArtwork' and (length(p_document->'design'->>'backgroundArtwork')>2800000 or (p_document->'design'->>'backgroundArtwork') !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$'))
 then raise exception using errcode='22023',message='Invalid reusable template design or file exceeds 3 MB';end if;
 perform pg_advisory_xact_lock(hashtextextended('megapost-templates|'||p_scope||'|'||coalesce(target_branch,''),0));
 if p_id is null and (select count(*) from megapost.templates where library_scope=p_scope and branch_code is not distinct from target_branch)>=30 then raise exception using errcode='22023',message='Shared template limit reached';end if;
 if coalesce((select sum(octet_length(document::text)) from megapost.templates where library_scope=p_scope and branch_code is not distinct from target_branch and id is distinct from p_id),0)+octet_length(p_document::text)>31457280 then raise exception using errcode='22023',message='Shared template storage limit reached';end if;
 if p_id is null then insert into megapost.templates(library_scope,branch_code,owner_id,title,document) values(p_scope,target_branch,p_actor,btrim(p_title),p_document) returning * into t;
 else update megapost.templates set title=btrim(p_title),document=p_document,revision=revision+1,updated_at=now() where id=p_id returning * into t;end if;
 return jsonb_build_object('id',t.id,'name',t.title,'scope',t.library_scope,'revision',t.revision,'can_edit',true);
end;$$;
revoke all on function public.megapost_template_action(uuid,text,text,uuid,text,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.megapost_template_action(uuid,text,text,uuid,text,text,integer,jsonb) to service_role;
notify pgrst,'reload schema';

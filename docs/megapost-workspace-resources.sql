-- MegaPost shared project and photo resources. No browser table grants.
create schema if not exists megapost;
revoke all on schema megapost from public,anon,authenticated;
grant usage on schema megapost to service_role;
create table megapost.projects (
 id uuid primary key default gen_random_uuid(), branch_code text not null, owner_id uuid not null references public.user_profiles(id),
 title text not null check(length(btrim(title)) between 1 and 100), revision integer not null default 1 check(revision>0),
 document jsonb not null check(jsonb_typeof(document)='object' and octet_length(document::text)<=5242880),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index megapost_project_branch on megapost.projects(branch_code,updated_at desc);
create table megapost.photos(
 id uuid primary key default gen_random_uuid(), barcode text not null check(length(barcode) between 1 and 80),
 description text not null check(length(description)<=500), owner_id uuid not null references public.user_profiles(id),
 original text not null, cutout text not null, source_url text not null default '' check(length(source_url)<=1800),
 created_at timestamptz not null default now(),
 check(octet_length(original)+octet_length(cutout)<=4194304),
 check(original~'^data:image/(png|jpeg|webp);base64,' and cutout~'^data:image/(png|jpeg|webp);base64,')
);
create index megapost_photo_barcode on megapost.photos(barcode,created_at desc);
alter table megapost.projects enable row level security;
alter table megapost.photos enable row level security;
revoke all on megapost.projects,megapost.photos from public,anon,authenticated;
grant select,insert,update,delete on megapost.projects to service_role;
grant select,insert on megapost.photos to service_role;

create function megapost.member(p_actor uuid,p_branch text) returns public.user_profiles
language plpgsql stable security invoker set search_path='' as $$
declare a public.user_profiles%rowtype;
begin
 select p.* into a from public.user_profiles p where p.id=p_actor and p.is_active and not p.must_change_password
 and (p.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN') or (p.role_key='BRANCH_USER' and upper(btrim(p.legacy_role))='TEAM LEADER'));
 if not found or not exists(select 1 from public.branches b where b.branch_code=p_branch and b.status='ACTIVE' and b.operational_status='ON'
  and (a.role_key='SYSTEM_ADMIN' or b.id=a.branch_id)) then raise exception using errcode='42501',message='Active authorized Studio branch required';end if;
 return a;
end;$$;
revoke all on function megapost.member(uuid,text) from public,anon,authenticated;
grant execute on function megapost.member(uuid,text) to service_role;

create function public.megapost_project_action(p_actor uuid,p_branch text,p_action text,p_id uuid default null,p_title text default null,p_revision integer default null,p_document jsonb default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.user_profiles%rowtype; p megapost.projects%rowtype; result jsonb;
begin
 a:=megapost.member(p_actor,p_branch);
 if p_action='list' then
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title,'revision',revision,'updated_at',updated_at,'can_edit',owner_id=p_actor or a.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN')) order by updated_at desc),'[]'::jsonb) into result from megapost.projects where branch_code=p_branch;
  return result;
 elsif p_action='get' then
  select * into p from megapost.projects where id=p_id and branch_code=p_branch;
  if not found then raise exception using errcode='22023',message='Project unavailable for this branch';end if;
  return jsonb_build_object('id',p.id,'title',p.title,'revision',p.revision,'document',p.document,'can_edit',p.owner_id=p_actor or a.role_key in ('SYSTEM_ADMIN','BRANCH_ADMIN'));
 elsif p_action='save' then
  if length(btrim(coalesce(p_title,''))) not between 1 and 100 or jsonb_typeof(p_document) is distinct from 'object' or p_document->>'branch' is distinct from p_branch
    or p_document->>'version' is distinct from '1' or octet_length(p_document::text)>5242880
    or p_document ?| array['access_token','refresh_token','password','session','offer'] then raise exception using errcode='22023',message='Invalid project or project exceeds 5 MB';end if;
  perform pg_advisory_xact_lock(hashtextextended('megapost-projects|'||p_branch,0));
  if p_id is not null then
   select * into p from megapost.projects where id=p_id and branch_code=p_branch for update;
   if not found or (p.owner_id<>p_actor and a.role_key not in ('SYSTEM_ADMIN','BRANCH_ADMIN')) then raise exception using errcode='42501',message='Project unavailable or read-only';end if;
   if p.revision is distinct from p_revision then raise exception using errcode='22023',message='Project changed. Retrieve latest or duplicate as new';end if;
  elsif (select count(*) from megapost.projects where branch_code=p_branch)>=50 then raise exception using errcode='22023',message='Branch project limit reached';end if;
  if coalesce((select sum(octet_length(document::text)) from megapost.projects where branch_code=p_branch and id is distinct from p_id),0)+octet_length(p_document::text)>31457280 then raise exception using errcode='22023',message='Branch project storage limit reached. Use local backups or remove older projects';end if;
  if p_id is null then insert into megapost.projects(branch_code,owner_id,title,document) values(p_branch,p_actor,btrim(p_title),p_document) returning * into p;
  else update megapost.projects set title=btrim(p_title),document=p_document,revision=revision+1,updated_at=now() where id=p_id returning * into p;end if;
  return jsonb_build_object('id',p.id,'title',p.title,'revision',p.revision,'updated_at',p.updated_at,'can_edit',true);
 elsif p_action='delete' then
  select * into p from megapost.projects where id=p_id and branch_code=p_branch for update;
  if not found or (p.owner_id<>p_actor and a.role_key not in ('SYSTEM_ADMIN','BRANCH_ADMIN')) then raise exception using errcode='42501',message='Project unavailable or read-only';end if;
  if p.revision is distinct from p_revision then raise exception using errcode='22023',message='Project changed; reload first';end if;
  delete from megapost.projects where id=p_id;return jsonb_build_object('deleted',true);
 end if;
 raise exception using errcode='22023',message='Unknown project action';
end;$$;

create function public.megapost_photo_action(p_actor uuid,p_branch text,p_action text,p_barcode text,p_id uuid default null,p_description text default '',p_original text default '',p_cutout text default '',p_source text default '')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v megapost.photos%rowtype; result jsonb;
begin
 perform megapost.member(p_actor,p_branch);
 if length(btrim(coalesce(p_barcode,''))) not between 1 and 80 then raise exception using errcode='22023',message='Valid exact barcode required';end if;
 if p_action='list' then
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'barcode',barcode,'description',description,'source',source_url,'created_at',created_at) order by created_at desc),'[]'::jsonb) into result from megapost.photos where barcode=p_barcode;
  return result;
 elsif p_action='get' then
  select * into v from megapost.photos where id=p_id and barcode=p_barcode;
  if not found then raise exception using errcode='22023',message='Photo unavailable';end if;
  return jsonb_build_object('original',v.original,'cutout',v.cutout,'source',v.source_url);
 elsif p_action='save' then
  if not exists(select 1 from public.product_master where barcode=p_barcode) and not exists(select 1 from promotion_registry.offers where barcode=p_barcode and revoked_at is null) then raise exception using errcode='22023',message='Barcode does not match a catalog product';end if;
  if length(coalesce(p_description,''))>500 or coalesce(p_original,'') !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$' or coalesce(p_cutout,'') !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$' or octet_length(p_original)+octet_length(p_cutout)>4194304 then raise exception using errcode='22023',message='Invalid photo or combined size exceeds 4 MB';end if;
  if coalesce(p_source,'')<>'' and (length(p_source)>1800 or p_source !~ '^https://www\.1stmegasaver\.com\.ph/wp-content/uploads/') then raise exception using errcode='22023',message='Invalid official image source';end if;
  perform pg_advisory_xact_lock(hashtextextended('megapost-photo-library',0));
  if (select count(*) from megapost.photos where barcode=p_barcode)>=5 then raise exception using errcode='22023',message='Maximum five shared photos per barcode';end if;
  if coalesce((select sum(octet_length(original)+octet_length(cutout)) from megapost.photos),0)+octet_length(p_original)+octet_length(p_cutout)>52428800 then raise exception using errcode='22023',message='Shared library storage limit reached';end if;
  insert into megapost.photos(barcode,description,owner_id,original,cutout,source_url) values(p_barcode,coalesce(p_description,''),p_actor,p_original,p_cutout,coalesce(p_source,'')) returning * into v;
  return jsonb_build_object('id',v.id,'barcode',v.barcode);
 end if;
 raise exception using errcode='22023',message='Unknown photo action';
end;$$;
revoke all on function public.megapost_project_action(uuid,text,text,uuid,text,integer,jsonb),public.megapost_photo_action(uuid,text,text,text,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.megapost_project_action(uuid,text,text,uuid,text,integer,jsonb),public.megapost_photo_action(uuid,text,text,text,uuid,text,text,text,text) to service_role;
notify pgrst,'reload schema';

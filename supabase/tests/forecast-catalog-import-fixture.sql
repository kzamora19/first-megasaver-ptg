-- Extends the existing disposable authorization fixture. No production data.
alter table public.product_master alter column brand set default '';
create table public.product_srp (
 id uuid primary key default gen_random_uuid(), barcode text not null unique,
 model_description text not null, srp numeric(14,2) not null default 0 check(srp>=0),
 import_date timestamptz not null default now(), source_file text not null default ''
);
create table public.price_memos (id uuid primary key,branch_id uuid);
create table public.memo_products (barcode text,memo_id uuid);
grant select,insert,update on public.product_srp to service_role;
insert into public.product_master(barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
values('123','Old description','Existing brand','TV','LED','fixture',now(),now()),
 ('00000125','Existing price','Existing brand','TV','LED','fixture',now(),now());
insert into public.product_srp(barcode,model_description,srp,source_file)
values('00000125','Existing price',100,'fixture');

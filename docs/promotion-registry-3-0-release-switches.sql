-- Administrative, server-only release gates; independent of public build flags.
-- All new consumer paths start disabled; a controlled admin import is separate
-- from any effective-price or historical-sales cutover.
create table promotion_registry.release_switches (
 name text primary key check(name in ('admin_import','registry_read','ptg_queue','megapost','sales_read','sales_write','reversion')),
 enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
alter table promotion_registry.release_switches enable row level security;
revoke all on promotion_registry.release_switches from public,anon,authenticated;
grant select on promotion_registry.release_switches to service_role;
insert into promotion_registry.release_switches(name) values ('admin_import'),('registry_read'),('ptg_queue'),('megapost'),('sales_read'),('sales_write'),('reversion');
create function public.promotion_registry_release_enabled(p_name text) returns boolean
language sql stable security invoker set search_path='' as $$
 select coalesce((select enabled from promotion_registry.release_switches where name=p_name),false)
$$;
revoke all on function public.promotion_registry_release_enabled(text) from public,anon,authenticated;
grant execute on function public.promotion_registry_release_enabled(text) to service_role;
notify pgrst,'reload schema';

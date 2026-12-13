-- Import upserts must not replace confirmed metadata with blank fields.
create or replace function public.preserve_product_master_import_metadata()
returns trigger language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
 if new.imported_at is distinct from old.imported_at then
   new.description := coalesce(nullif(btrim(new.description),''),old.description);
   new.brand := coalesce(nullif(btrim(new.brand),''),old.brand);
   new.category := coalesce(nullif(btrim(new.category),''),old.category);
   new.sub_category := coalesce(nullif(btrim(new.sub_category),''),old.sub_category);
 end if;
 return new;
end $$;
revoke execute on function public.preserve_product_master_import_metadata() from public, anon, authenticated;
create trigger preserve_product_master_import_metadata before update on public.product_master
for each row execute function public.preserve_product_master_import_metadata();

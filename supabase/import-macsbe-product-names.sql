begin;

create function public.import_macsbe_product_names(p_source_file text, p_rows jsonb)
returns integer language plpgsql security invoker set search_path = pg_catalog, public as $$
declare v_count integer;
begin
  if nullif(btrim(p_source_file),'') is null or length(p_source_file)>240
    or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Provide a source file and product rows.';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 10000 then
    raise exception 'Provide between 1 and 10000 products.';
  end if;
  if exists(select 1 from jsonb_to_recordset(p_rows) x(barcode text, description text)
    where coalesce(barcode,'') !~ '^[A-Z0-9-]{1,64}$'
       or coalesce(length(btrim(description)),0) not between 1 and 500) then
    raise exception 'Every product must have a valid item code and name.';
  end if;

  insert into public.product_master as current_product
    (barcode,description,brand,category,sub_category,source_file,imported_at,updated_at)
  select barcode,btrim(description),'','','',p_source_file,now(),now()
  from jsonb_to_recordset(p_rows) x(barcode text,description text)
  on conflict(barcode) do update set description=excluded.description,updated_at=excluded.updated_at
    where current_product.description is distinct from excluded.description;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.import_macsbe_product_names(text,jsonb) from public, anon, authenticated;
grant execute on function public.import_macsbe_product_names(text,jsonb) to service_role;
commit;

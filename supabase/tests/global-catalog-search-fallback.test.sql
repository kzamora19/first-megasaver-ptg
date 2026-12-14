-- Run after candidate on isolated staging only.
begin;
do $test$
declare result jsonb;
begin
  insert into public.product_master(barcode,description,brand,category,sub_category) values ('00098987','SYNTHETIC CATALOG FALLBACK QX98987','SYNTHETIC','REFRIGERATOR','TWO DOOR');
  foreach result in array array[
    public.ptg_ordered_product_search('98987',null,true,1,null,false,null,false),
    public.ptg_ordered_product_search('00098987',null,true,1,null,false,null,false),
    public.ptg_ordered_product_search('QX98987',null,true,1,null,false,null,false),
    public.ptg_ordered_product_search('98987',null,true,1,array['98987'],false,null,false),
    public.ptg_ordered_product_search_secure('98987',null,true,1,null,false,null,false,false)
  ] loop
    if not exists(select 1 from jsonb_array_elements(result->'products') p where p->>'barcode'='00098987' and p->>'price_tag_status'='CATALOG ONLY' and p->'srp'='null'::jsonb and p->'tag_this'='null'::jsonb and p->>'eligible_for_price_tag'='false') then raise exception 'catalog fallback missing or unsafe: %',result; end if;
  end loop;
  foreach result in array array[
    public.ptg_ordered_product_search('98987',null,true,1,array['1'],false,null,false),
    public.ptg_ordered_product_search('98987',null,true,1,null,true,null,false),
    public.ptg_ordered_product_search('98987',null,true,1,null,false,null,true),
    public.ptg_ordered_product_search_secure('98987',null,true,1,null,false,null,false,true)
  ] loop
    if exists(select 1 from jsonb_array_elements(result->'products') p where p->>'barcode'='00098987') then raise exception 'catalog leaked into filtered search: %',result; end if;
  end loop;
end $test$;
do $test$
declare result jsonb;
begin
  insert into public.product_master(barcode,description,brand,category,sub_category) values ('00098988','SYNTHETIC PRICED QX98988','SYNTHETIC','REFRIGERATOR','TWO DOOR');
  insert into public.product_srp(barcode,model_description,srp) values ('98988','SYNTHETIC PRICED QX98988',12345);
  result := public.ptg_ordered_product_search('98988',null,true,1,null,false,null,false);
  if (result->>'total')::integer <> 1 or not exists(select 1 from jsonb_array_elements(result->'products') p where p->>'price_tag_status'='SRP ONLY' and (p->>'srp')::numeric=12345) then
    raise exception 'priced offer regression: %',result;
  end if;
  result := public.ptg_ordered_product_search('98987',null,false,1,null,false,null,false);
  if not exists(select 1 from jsonb_array_elements(result->'products') p where p->>'barcode'='00098987' and p->>'price_tag_status'='CATALOG ONLY') then
    raise exception 'non-admin search regression: %',result;
  end if;
end $test$;
rollback;

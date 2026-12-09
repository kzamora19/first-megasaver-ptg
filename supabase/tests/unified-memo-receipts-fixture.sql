-- Synthetic writer contract fixture; actual memo writer regression remains separate.
create table public.qa_memo_writes(kind text,memo text,period text,products jsonb,primary key(kind,memo,period));
grant select,insert,update on public.qa_memo_writes to service_role;
create function public.import_price_memo(uuid,text,text,text,text,uuid,text,jsonb) returns jsonb language plpgsql as $$
begin
 insert into public.qa_memo_writes values('regular',$2,$3,$8) on conflict do nothing;
 if not found then return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',0);end if;
 return jsonb_build_object('skipped',false,'duplicate',false,'totalProducts',jsonb_array_length($8));
end $$;
create function public.import_price_memo(uuid,text,text,text,text,uuid,text,jsonb,text) returns jsonb language sql as $$select public.import_price_memo($1,$2,$3,$4,$5,$6,$7,$8)$$;
create function public.import_subdealer_price_memo(text,text,text,uuid,text,jsonb) returns jsonb language plpgsql as $$
begin
 insert into public.qa_memo_writes values('subdealer',$1,$2,$6) on conflict do nothing;
 if not found then return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',0);end if;
 return jsonb_build_object('skipped',false,'duplicate',false,'totalProducts',jsonb_array_length($6));
end $$;
create function public.ptg_import_named_promotion_pdf(text,text,text,uuid,jsonb,text,text) returns jsonb language plpgsql as $$
begin
 insert into public.qa_memo_writes values('promotion',$1,$2,$5) on conflict do nothing;
 if not found then return jsonb_build_object('skipped',true,'duplicate',true,'totalProducts',1,'addedProducts',0);end if;
 return jsonb_build_object('skipped',false,'duplicate',false,'totalProducts',jsonb_array_length($5),'addedProducts',jsonb_array_length($5));
end $$;

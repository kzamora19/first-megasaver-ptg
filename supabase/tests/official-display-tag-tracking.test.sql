do $$
begin
 if has_function_privilege('authenticated','public.ptg_display_tag_confirm(uuid,uuid,uuid,text,text,text,text,numeric,date)','EXECUTE')
  or has_function_privilege('anon','public.ptg_display_tag_board(uuid,uuid,text)','EXECUTE') then raise exception 'Unexpected public execution grant';end if;
 if has_table_privilege('authenticated','ptg_display_private.events','SELECT') then raise exception 'Unexpected history access';end if;
end $$;
set role service_role;
do $$
declare sa uuid:='00000000-0000-4000-8000-000000000001'; sas uuid:='00000000-0000-4000-8000-000000000011';
 ba uuid:='00000000-0000-4000-8000-000000000002'; bas uuid:='00000000-0000-4000-8000-000000000012';
 bu uuid:='00000000-0000-4000-8000-000000000003'; bus uuid:='00000000-0000-4000-8000-000000000013';
 cu uuid:='00000000-0000-4000-8000-000000000004'; cus uuid:='00000000-0000-4000-8000-000000000014';
 sv uuid:='00000000-0000-4000-8000-000000000005'; svs uuid:='00000000-0000-4000-8000-000000000015';
 req uuid:='20000000-0000-4000-8000-000000000001'; today date:=(now() at time zone 'Asia/Manila')::date;
 r jsonb; board jsonb;
begin
 -- Initial confirmed installation by branch staff.
 r:=public.ptg_display_tag_confirm(bu,bus,req,'stg','000123','Regular','unit only',100,today-5);
 if r->>'recovered'<>'false' or r->>'stillOpen'<>'false' then raise exception 'Initial confirmation failed %',r;end if;
 -- Same request replays the original event, never a second history row.
 r:=public.ptg_display_tag_confirm(bu,bus,req,'STG','000123','REGULAR','UNIT ONLY',100,today-5);
 if r->>'recovered'<>'true' then raise exception 'Replay not recovered';end if;
 begin perform public.ptg_display_tag_confirm(bu,bus,req,'STG','000123','REGULAR','UNIT ONLY',101,today-5); raise exception 'Reused request accepted';
 exception when invalid_parameter_value then null;end;
 -- Permissions and branch scope.
 begin perform public.ptg_display_tag_flag(bu,bus,'STG','[{"barcode":"000123","variant":"UNIT ONLY","new_price":120}]'); raise exception 'Branch user flagged';
 exception when insufficient_privilege then null;end;
 begin perform public.ptg_display_tag_board(cu,cus,'STG'); raise exception 'Other branch user read STG';
 exception when insufficient_privilege then null;end;
 begin perform public.ptg_display_tag_confirm(sv,svs,gen_random_uuid(),'STG','000123','','UNIT ONLY',120,today); raise exception 'Viewer confirmed';
 exception when insufficient_privilege then null;end;
 begin perform public.ptg_display_tag_board(sa,sas,'OLD'); raise exception 'Inactive branch allowed';
 exception when invalid_parameter_value then null;end;
 begin perform public.ptg_display_tag_confirm(bu,bus,gen_random_uuid(),'STG','000123','','UNIT ONLY',120,today+1); raise exception 'Future date allowed';
 exception when invalid_parameter_value then null;end;
 perform public.ptg_display_tag_board(sv,svs,'STG');
 -- Branch admin flags a price change; an unchanged price is not flagged.
 r:=public.ptg_display_tag_flag(ba,bas,'STG','[{"barcode":"000123","campaign":"regular","variant":"Unit Only","new_price":120,"offer_id":"offer-a"},{"barcode":"000999","new_price":50},{"barcode":"000123","variant":"UNIT ONLY","new_price":120}]');
 if r->>'opened'<>'2' or r->>'unchanged'<>'1' then raise exception 'Flag counts wrong %',r;end if;
 r:=public.ptg_display_tag_flag(sa,sas,'STG','[{"barcode":"000123","variant":"UNIT ONLY","new_price":125}]');
 if r->>'superseded'<>'1' or r->>'opened'<>'1' then raise exception 'Supersede failed %',r;end if;
 -- A replacement at a different price keeps the follow-up visible.
 r:=public.ptg_display_tag_confirm(bu,bus,gen_random_uuid(),'STG','000123','REGULAR','UNIT ONLY',120,today);
 if r->>'stillOpen'<>'true' then raise exception 'Wrong-price replacement closed follow-up';end if;
 board:=public.ptg_display_tag_board(ba,bas,'STG');
 if jsonb_array_length(board->'open')<>2 then raise exception 'Unconfirmed tags not visible %',board->'open';end if;
 if (select (t->>'price')::numeric from jsonb_array_elements(board->'tags') t where t->>'barcode'='000123')<>120 then raise exception 'Current tag not updated';end if;
 r:=public.ptg_display_tag_confirm(bu,bus,gen_random_uuid(),'STG','000123','REGULAR','UNIT ONLY',125,today);
 if r->>'stillOpen'<>'false' then raise exception 'Matching replacement did not close follow-up';end if;
 board:=public.ptg_display_tag_board(bu,bus,'STG');
 if jsonb_array_length(board->'open')<>1 or board->'open'->0->>'barcode'<>'000999' then raise exception 'Open list wrong %',board->'open';end if;
 if jsonb_array_length(board->'history')<>7 then raise exception 'History count % ',jsonb_array_length(board->'history');end if;
 -- A tag already at the target price is not re-flagged.
 r:=public.ptg_display_tag_flag(ba,bas,'STG','[{"barcode":"000123","variant":"UNIT ONLY","new_price":125}]');
 if r->>'alreadyCurrent'<>'1' or r->>'opened'<>'0' then raise exception 'Current tag re-flagged %',r;end if;
 -- An older late confirmation never overwrites the newer current tag.
 perform public.ptg_display_tag_confirm(bu,bus,gen_random_uuid(),'STG','000123','REGULAR','UNIT ONLY',90,today-30);
 if (select price from ptg_display_private.tags where barcode='000123')<>125 then raise exception 'Older confirmation overwrote current tag';end if;
 -- CAU staff see only their own branch.
 if jsonb_array_length(public.ptg_display_tag_board(cu,cus,'CAU')->'open')<>0 then raise exception 'Branch leak';end if;
end $$;
reset role;
do $$begin
 begin update ptg_display_private.events set price=1; raise exception 'History was mutable';
 exception when insufficient_privilege then null;end;
 if (select count(*) from public.security_audit_logs where event_category='DISPLAY_TAG')<>7 then raise exception 'Audit count %',(select count(*) from public.security_audit_logs where event_category='DISPLAY_TAG');end if;
end $$;
update public.app_sessions set revoked_at=now();
set role service_role;
do $$begin
 begin perform public.ptg_display_tag_board('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000011','STG'); raise exception 'Revoked session allowed';
 exception when insufficient_privilege then null;end;
end $$;
reset role;

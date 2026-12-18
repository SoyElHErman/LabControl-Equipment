-- Synthetic records, isolated from the real inventory; rollback is mandatory.
begin;
insert into public.app_user_invites(email,name,access_level) values ('labcontrol-drafts-test@example.invalid','Draft rollback test','editor');
insert into auth.users(id,email) values ('d03960a5-5550-4456-9692-084548679a10','labcontrol-drafts-test@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','d03960a5-5550-4456-9692-084548679a10',true);
do $$
declare d public.equipment_risk_drafts; v integer; assessment uuid; base jsonb;
begin
  insert into public.equipments(id,asset_tag,name,type) values ('draft-rollback','draft-rollback','Temporary test','Otro');
  d:=public.save_equipment_risk_draft('draft-rollback','maintenance','{"answers":{"use":2}}','Mantenimiento proveedor',0);
  if d.revision<>1 then raise exception 'Unexpected draft revision'; end if;
  if exists(select 1 from public.equipment_risk_assessments where equipment_id='draft-rollback') then raise exception 'Partial save created history'; end if;
  begin
    perform public.submit_equipment_risk_draft('draft-rollback','maintenance',1);
    raise exception 'Incomplete draft incorrectly submitted';
  exception when others then if SQLERRM not like '%Completa las respuestas%' then raise; end if; end;
  base:='{"answers":{"use":1,"redundancy":1,"impact":1,"wear":1,"history":2,"detection":1,"environment":1,"tolerance":1,"changes":1},"applicable":"yes","requirement":"none","evidence":"Documented use and discipline evidence"}';
  d:=public.save_equipment_risk_draft('draft-rollback','maintenance',base,'Mantenimiento proveedor',1);
  v:=d.revision;
  d:=public.save_equipment_risk_draft('draft-rollback','maintenance',base,'Mantenimiento proveedor',v);
  if d.revision<>v then raise exception 'No-op save incremented revision'; end if;
  begin
    perform public.save_equipment_risk_draft('draft-rollback','maintenance','{}','Mantenimiento proveedor',1);
    raise exception 'Concurrent overwrite incorrectly allowed';
  exception when others then if SQLERRM not like '%Otro usuario%' then raise; end if; end;
  assessment:=public.submit_equipment_risk_draft('draft-rollback','maintenance',v);
  if public.submit_equipment_risk_draft('draft-rollback','maintenance',v)<>assessment then raise exception 'Repeated submit duplicated revision'; end if;
  if (select count(*) from public.equipment_risk_assessments where equipment_id='draft-rollback')<>1 then raise exception 'Submission created unrelated disciplines'; end if;
  perform public.approve_equipment_risk(assessment,12,'Approved for rollback workflow test',current_date+365,false,null);
  d:=public.save_equipment_risk_draft('draft-rollback','maintenance',base || '{"evidence":"Revised evidence"}','Mantenimiento proveedor',v);
  if not exists(select 1 from public.equipment_risk_assessments where id=assessment and status='approved') then raise exception 'Draft modified prior approval'; end if;
  if exists(select 1 from public.service_plans where equipment_id='draft-rollback') then raise exception 'Draft or non-applied approval changed plans'; end if;
  begin
    update public.equipment_risk_drafts set input='{}' where equipment_id='draft-rollback';
    raise exception 'Direct draft update incorrectly permitted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.profiles set access_level='viewer' where id='d03960a5-5550-4456-9692-084548679a10';
set local role authenticated;
do $$
begin
  if (select count(*) from public.equipment_risk_drafts where equipment_id='draft-rollback')<>1 then raise exception 'Viewer cannot read drafts'; end if;
  begin
    perform public.save_equipment_risk_draft('draft-rollback','maintenance','{}','Mantenimiento proveedor',3);
    raise exception 'Viewer incorrectly permitted to save';
  exception when others then if SQLERRM not like '%Acceso denegado%' then raise; end if; end;
  begin
    perform public.submit_equipment_risk_draft('draft-rollback','maintenance',3);
    raise exception 'Viewer incorrectly permitted to submit';
  exception when others then if SQLERRM not like '%Acceso denegado%' then raise; end if; end;
end $$;
rollback;

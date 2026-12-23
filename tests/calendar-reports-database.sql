begin;
insert into public.app_user_invites(email,name,access_level) values('labcontrol-calendar-test@example.invalid','Calendar rollback test','editor');
insert into auth.users(id,email) values('c127b1b0-5550-4456-9692-084548679a10','labcontrol-calendar-test@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','c127b1b0-5550-4456-9692-084548679a10',true);
do $$
declare base jsonb; r jsonb; d public.equipment_risk_drafts; a uuid; n integer;
begin
  insert into public.equipments(id,asset_tag,name,type) values('calendar-rollback','calendar-rollback','Temporary test','Otro');
  base:='{"answers":{"use":1,"redundancy":1,"impact":1,"wear":1,"history":2,"detection":1,"environment":1,"tolerance":1,"changes":1},"applicable":"yes","requirement":"none","evidence":"Documented use and verification procedure","verificationPolicy":"calendar-v3","verificationFrequency":"30"}';
  foreach n in array array[1,7,30] loop
    r:=public.calculate_equipment_risk('verification',base || jsonb_build_object('verificationFrequency',n));
    if r->>'version'<>'HG-RISK-3' or r->>'beforeEachUse'<>'false' or not (r->>'approvable')::boolean or (r->>'value')::int<>n then raise exception 'Calendar verification mismatch: %',r; end if;
  end loop;
  r:=public.calculate_equipment_risk('verification',base || '{"requirement":"required","requirementRef":"OEM manual","maxInterval":"7"}');
  if (r->>'approvable')::boolean then raise exception 'Mandatory limit bypassed'; end if;
  r:=public.calculate_equipment_risk('verification',base-'verificationPolicy');
  if r->>'version'<>'HG-RISK-2' or r->>'beforeEachUse'<>'true' then raise exception 'Historical calculation changed'; end if;
  d:=public.save_equipment_risk_draft('calendar-rollback','verification',base,'Verificación interna',0);
  a:=public.submit_equipment_risk_draft('calendar-rollback','verification',d.revision);
  if (select policy_version from public.equipment_risk_assessments where id=a)<>'HG-RISK-3' then raise exception 'Wrong submitted policy'; end if;
  begin
    perform public.approve_equipment_risk(a,14,'Invalid fourteen day interval',current_date+365,true,current_date+14);
    raise exception 'Nonstandard interval accepted';
  exception when others then if SQLERRM not like '%Elige diaria%' then raise; end if; end;
  perform public.approve_equipment_risk(a,30,'Monthly verification accepted for this equipment',current_date+365,true,current_date+30);
  if not exists(select 1 from public.service_plans where equipment_id='calendar-rollback' and frequency_days=30 and not before_each_use) then raise exception 'Monthly plan incorrectly forced pre-use'; end if;
  begin
    insert into public.equipment_reports(equipment_id,service_type,report_date,file_name,storage_path,mime_type,byte_size)
      values('calendar-rollback','Mantenimiento',current_date,'missing.pdf','calendar-rollback/missing.pdf','application/pdf',16);
    raise exception 'Missing upload accepted';
  exception when others then if SQLERRM not like '%Sube el archivo%' then raise; end if; end;
end $$;
reset role;
-- Metadata fixture only; never uploads or persists an actual object.
insert into storage.objects(bucket_id,name,owner_id,metadata) values('equipment-reports','calendar-rollback/fixture.pdf','c127b1b0-5550-4456-9692-084548679a10','{"mimetype":"application/pdf","size":16}');
set local role authenticated;
insert into public.equipment_reports(equipment_id,service_type,report_date,file_name,storage_path,mime_type,byte_size)
 values('calendar-rollback','Mantenimiento',current_date,'fixture.pdf','calendar-rollback/fixture.pdf','application/pdf',16);
reset role;
update public.profiles set access_level='viewer' where id='c127b1b0-5550-4456-9692-084548679a10';
set local role authenticated;
do $$
begin
  if (select count(*) from public.equipment_reports where equipment_id='calendar-rollback')<>1 then raise exception 'Viewer cannot read report'; end if;
  begin
    insert into public.equipment_reports(equipment_id,service_type,report_date,file_name,storage_path,mime_type,byte_size)
      values('calendar-rollback','Mantenimiento',current_date,'denied.pdf','calendar-rollback/denied.pdf','application/pdf',16);
    raise exception 'Viewer can write reports';
  exception when others then if SQLERRM not like '%Acceso denegado%' and SQLERRM not like '%row-level security%' then raise; end if; end;
end $$;
rollback;

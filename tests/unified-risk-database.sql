-- Synthetic records only; every change is rolled back.
begin;
insert into public.app_user_invites(email,name,access_level) values ('labcontrol-unified-test@example.invalid','Rollback test','editor');
insert into auth.users(id,email) values ('ec99fa73-5550-4456-9692-084548679a10','labcontrol-unified-test@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','ec99fa73-5550-4456-9692-084548679a10',true);
do $$
declare answers jsonb; base jsonb; scopes jsonb; batch uuid; assessment uuid; count_before integer;
begin
  answers:='{"use":1,"redundancy":1,"impact":1,"wear":1,"history":1,"detection":1,"environment":1,"tolerance":1,"changes":1}';
  base:=jsonb_build_object('answers',answers,'applicable','yes','requirement','none','evidence','Documented test use','historyRef','Two conforming cycles');
  select jsonb_agg(jsonb_build_object('kind',kind,'input',base,'plan_type',service)) into scopes
    from (values ('maintenance','Mantenimiento proveedor'),('verification','Verificación interna'),('calibration','Calibración'),('qualification','Calificación')) t(kind,service);
  insert into public.equipments(id,asset_tag,name,type) values ('unified-rollback','unified-rollback','Temporary test','Otro');
  batch:=public.submit_equipment_risk_batch('unified-rollback',answers,'Common documented context',scopes);
  if (select count(*) from public.equipment_risk_assessments where batch_id=batch)<>4 then raise exception 'Batch must create four assessments'; end if;
  if (select count(distinct input->'answers') from public.equipment_risk_assessments where batch_id=batch)<>1 then raise exception 'Questionnaire must be shared'; end if;
  if exists(select 1 from public.service_plans where equipment_id='unified-rollback') then raise exception 'Saving must not modify plans'; end if;
  select id into assessment from public.equipment_risk_assessments where batch_id=batch and kind='verification';
  if (select result->>'mode' from public.equipment_risk_assessments where id=assessment)<>'before_use' then raise exception 'Low-risk verification needs pre-use, not a monthly interval'; end if;
  perform public.approve_equipment_risk(assessment,null,'Mandatory pre-use check accepted',current_date+365,true,null);
  if not exists(select 1 from public.service_plans where equipment_id='unified-rollback' and before_each_use and next_due is null and frequency_days is null) then raise exception 'Pre-use plan incorrectly applied'; end if;
  select jsonb_agg(d || jsonb_build_object('input',(d->'input') || '{"additionalCheck":"weekly"}'::jsonb)) into scopes from jsonb_array_elements(scopes) d;
  batch:=public.submit_equipment_risk_batch('unified-rollback',answers,'Weekly procedure requires additional check',scopes);
  select id into assessment from public.equipment_risk_assessments where batch_id=batch and kind='verification';
  if (select result->>'value' from public.equipment_risk_assessments where id=assessment)<>'7' then raise exception 'Weekly requirement ignored'; end if;
  perform public.approve_equipment_risk(assessment,7,'Weekly check supplements pre-use check',current_date+365,true,current_date+7);
  if not exists(select 1 from public.service_plans where equipment_id='unified-rollback' and before_each_use and frequency_days=7 and next_due=current_date+7) then raise exception 'Weekly check must retain mandatory pre-use'; end if;
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,plan_type,policy_version)
    values('unified-rollback','verification',base || '{"applicable":"no","exemptionEvidence":"Attempted exemption"}','{}','Verificación interna','HG-RISK-2') returning id into assessment;
  begin
    perform public.approve_equipment_risk(assessment,null,'Attempted invalid verification exemption',current_date+365,true,null);
    raise exception 'Verification exemption incorrectly approved';
  exception when others then if SQLERRM not like '%Falta evidencia%' then raise; end if; end;
  select count(*) into count_before from public.equipment_risk_assessments where equipment_id='unified-rollback';
  begin
    perform public.submit_equipment_risk_batch('unified-rollback',answers,'Invalid partial batch','[]');
    raise exception 'Partial batch incorrectly allowed';
  exception when others then if SQLERRM not like '%cuestionario común%' then raise; end if; end;
  if (select count(*) from public.equipment_risk_assessments where equipment_id='unified-rollback')<>count_before then raise exception 'Batch was not atomic'; end if;
end $$;
reset role;
update public.profiles set access_level='viewer' where id='ec99fa73-5550-4456-9692-084548679a10';
set local role authenticated;
do $$
begin
  begin
    perform public.submit_equipment_risk_batch('unified-rollback','{}','Viewer attempt','[]');
    raise exception 'Viewer incorrectly permitted';
  exception when others then if SQLERRM not like '%Acceso denegado%' then raise; end if; end;
end $$;
rollback;

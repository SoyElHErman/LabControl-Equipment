-- Runs against the real schema, but all fixtures and changes are rolled back.
begin;
insert into public.app_user_invites(email,name,access_level) values ('labcontrol-risk-transaction-test@example.invalid','Rollback test','editor');
insert into auth.users(id,email) values ('b80b41f5-3d27-48a1-92c6-f456fe9eb180','labcontrol-risk-transaction-test@example.invalid');
update public.profiles set access_level='editor' where id='b80b41f5-3d27-48a1-92c6-f456fe9eb180';
set local role authenticated;
select set_config('request.jwt.claim.sub','b80b41f5-3d27-48a1-92c6-f456fe9eb180',true);
do $$
declare a uuid; b uuid; c uuid; score jsonb; assessment_input jsonb; n int;
begin
  assessment_input := '{"answers":{"use":1,"redundancy":1,"impact":1,"wear":1,"history":1,"detection":1,"environment":1,"tolerance":1,"changes":1},"applicable":"yes","requirement":"none","evidence":"Documented test evidence","historyRef":"Two conforming cycles"}'::jsonb;
  score:=public.calculate_equipment_risk('maintenance',assessment_input);
  if score->>'score'<>'0' or score->>'value'<>'24' then raise exception 'Incorrect calculation'; end if;
  insert into public.equipments(id,asset_tag,name,type) values ('risk-transaction-test','risk-transaction-test','Rollback fixture','Otro');
  insert into public.service_plans(equipment_id,service_type,last_done,next_due,frequency_months,cost)
    values ('risk-transaction-test','Mantenimiento proveedor',current_date,current_date+365,12,100);
  insert into public.equipment_events(id,equipment_id,event_date,event_type,result,cost)
    values ('risk-transaction-test','risk-transaction-test',current_date,'Mantenimiento proveedor','Conforme',100);
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,policy_version,plan_type)
    values ('risk-transaction-test','maintenance',assessment_input,'{}','HG-RISK-2','Mantenimiento proveedor') returning id into a;
  if (select result->>'score' from public.equipment_risk_assessments where id=a)<>'0' then raise exception 'Server did not recalculate'; end if;
  perform public.approve_equipment_risk(a,24,'Documented extension based on stability',current_date+365,true,(current_date+interval '24 months')::date);
  if (select frequency_months from public.service_plans where equipment_id='risk-transaction-test' and service_type='Mantenimiento proveedor')<>24 then raise exception 'Plan not updated'; end if;
  if (select status from public.equipment_risk_assessments where id=a)<>'approved' then raise exception 'Approval failed'; end if;
  begin
    perform public.approve_equipment_risk(a,24,'Duplicate test decision',current_date+365,false,null);
    raise exception 'Duplicate approval incorrectly allowed';
  exception when others then
    if SQLERRM not like '%ya fue revisada%' then raise; end if;
  end;
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,policy_version,plan_type)
    values ('risk-transaction-test','verification',assessment_input || '{"additionalCheck":"weekly"}'::jsonb,'{}','HG-RISK-2','Verificación interna') returning id into b;
  perform public.approve_equipment_risk(b,7,'Weekly check approved for this fixture',current_date+365,true,current_date+7);
  if (select frequency_days from public.service_plans where equipment_id='risk-transaction-test' and service_type='Verificación interna')<>7 then raise exception 'Weekly interval failed'; end if;
  if (select count(*) from public.equipment_events where equipment_id='risk-transaction-test')<>1 then raise exception 'History changed'; end if;
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,policy_version,plan_type)
    values ('risk-transaction-test','maintenance',assessment_input || '{"applicable":"no","exemptionEvidence":"Passive device, documented exemption"}'::jsonb,'{}','HG-RISK-2','Mantenimiento proveedor') returning id into c;
  perform public.approve_equipment_risk(c,null,'Exemption justified for passive device',current_date+365,true,null);
  if not (select is_suspended from public.service_plans where equipment_id='risk-transaction-test' and service_type='Mantenimiento proveedor') then raise exception 'Previous rule not preserved'; end if;
  if not exists(select 1 from public.service_plans where equipment_id='risk-transaction-test' and service_type='No requiere mantenimiento' and not is_suspended) then raise exception 'Exemption not applied'; end if;
  insert into public.service_plans(equipment_id,service_type,frequency_months) values('risk-transaction-test','Calibración/Mantención',12);
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,policy_version,plan_type)
    values ('risk-transaction-test','calibration',assessment_input,'{}','HG-RISK-2','Calibración/Mantención') returning id into c;
  perform public.approve_equipment_risk(c,12,'Combined calibration rule remains annual',current_date+365,true,current_date+30);
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,policy_version,plan_type)
    values ('risk-transaction-test','maintenance',assessment_input || '{"applicable":"no","exemptionEvidence":"Passive device documented"}'::jsonb,'{}','HG-RISK-2','Calibración/Mantención') returning id into c;
  begin
    perform public.approve_equipment_risk(c,null,'Should not disable combined calibration',current_date+365,true,null);
    raise exception 'Combined rule incorrectly suspended';
  exception when others then if SQLERRM not like '%Servicio combinado%' then raise; end if; end;
  if (select is_suspended from public.service_plans where equipment_id='risk-transaction-test' and service_type='Calibración/Mantención') then raise exception 'Combined rule changed after rejection'; end if;
  begin
    update public.equipment_risk_assessments set status='approved' where id=c;
    raise exception 'Direct approval incorrectly allowed';
  exception when others then if SQLERRM not like '%función de aprobación%' then raise; end if; end;
  update public.service_plans set cost=1 where equipment_id='risk-transaction-test' and service_type='Calibración/Mantención';
  begin
    perform public.approve_equipment_risk(c,null,'Stale assessment should not apply',current_date+365,false,null);
    raise exception 'Stale assessment incorrectly allowed';
  exception when others then if SQLERRM not like '%plan cambió%' then raise; end if; end;
end $$;
reset role;
update public.profiles set access_level='viewer' where id='b80b41f5-3d27-48a1-92c6-f456fe9eb180';
set local role authenticated;
do $$
begin
  begin
    perform public.approve_equipment_risk(gen_random_uuid(),1,'Unauthorized viewer test',current_date+365,false,null);
    raise exception 'Viewer incorrectly allowed';
  exception when others then
    if SQLERRM not like '%Acceso denegado%' then raise; end if;
  end;
end $$;
rollback;

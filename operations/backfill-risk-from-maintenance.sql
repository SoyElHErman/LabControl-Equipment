-- Run with psql -v actor_id=<authorized administrator/editor UUID> -f this_file.
-- Idempotent: only missing disciplines are created. No approval or plan changes.
begin;
select set_config('request.jwt.claim.sub', :'actor_id', true);
set local role authenticated;
do $$
declare
  source public.equipment_risk_assessments%rowtype;
  target_kind text; target_service text; default_service text;
  context_text text; derived_input jsonb; batch uuid;
  inserted_count integer:=0; affected_count integer:=0; equipment_inserted integer;
  original_ids uuid[]; original_hash text; plans_hash text; events_hash text; equipment_hash text;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  select array_agg(id order by id),md5(coalesce(string_agg(to_jsonb(a)::text,'|' order by id),''))
    into original_ids,original_hash from public.equipment_risk_assessments a;
  select md5(coalesce(string_agg(to_jsonb(s)::text,'|' order by equipment_id,service_type),'')) into plans_hash from public.service_plans s;
  select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) into events_hash from public.equipment_events e;
  select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) into equipment_hash from public.equipments e;
  for source in
    select distinct on (equipment_id) * from public.equipment_risk_assessments
    where kind='maintenance' order by equipment_id,created_at desc,id desc
  loop
    perform 1 from public.equipments where id=source.equipment_id for update;
    if not coalesce((public.calculate_equipment_risk('maintenance',source.input)->>'complete')::boolean,false) then
      continue;
    end if;
    batch:=gen_random_uuid(); equipment_inserted:=0;
    context_text:=coalesce(nullif(trim(source.input->>'context'),''),nullif(trim(source.input->>'evidence'),''),'Cuestionario de condición de uso previamente registrado en mantenimiento preventivo.');
    foreach target_kind in array array['verification','calibration','qualification'] loop
      if exists(select 1 from public.equipment_risk_assessments where equipment_id=source.equipment_id and kind=target_kind) then continue; end if;
      default_service:=case target_kind when 'verification' then 'Verificación interna' when 'calibration' then 'Calibración' else 'Calificación' end;
      target_service:=null;
      select service_type into target_service from public.service_plans
        where equipment_id=source.equipment_id and not is_suspended and
          (case target_kind when 'verification' then service_type ~* 'verifica|monitoreo'
            when 'calibration' then service_type ~* 'calibr' else service_type='Calificación' end)
        order by (service_type=default_service) desc,service_type limit 1;
      derived_input:=jsonb_build_object(
        'answers',source.input->'answers',
        'context',context_text,
        'evidence',context_text || E'\nRecomendación generada automáticamente, a solicitud del administrador, desde el cuestionario de mantenimiento preventivo. Pendiente confirmar requisitos y evidencia específicos de esta disciplina.',
        'applicable',case when target_kind='verification' then 'yes' else '' end,
        'requirement','unknown','maxInterval','','requirementRef','','historyRef','','exemptionEvidence','',
        'additionalCheck','risk',
        'source_maintenance_assessment_id',source.id,
        'source_policy_version',source.policy_version,
        'source_evaluator',source.created_by,
        'generation_method','reuse-maintenance-questionnaire-v2',
        'generation_authorized_by',auth.uid()
      );
      insert into public.equipment_risk_assessments(equipment_id,kind,input,result,plan_type,policy_version,batch_id)
        values(source.equipment_id,target_kind,derived_input,'{}',coalesce(target_service,default_service),'HG-RISK-2',batch);
      inserted_count:=inserted_count+1; equipment_inserted:=equipment_inserted+1;
    end loop;
    if equipment_inserted>0 then affected_count:=affected_count+1; end if;
  end loop;
  if original_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(a)::text,'|' order by id),'')) from public.equipment_risk_assessments a where id=any(coalesce(original_ids,'{}'::uuid[])))
    then raise exception 'Se modificó una evaluación preexistente; operación cancelada'; end if;
  if plans_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(s)::text,'|' order by equipment_id,service_type),'')) from public.service_plans s)
    or events_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) from public.equipment_events e)
    or equipment_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) from public.equipments e)
    then raise exception 'Cambió el inventario, plan o bitácora durante la operación; revisar y reintentar'; end if;
  perform set_config('labcontrol.risk_backfill_result',jsonb_build_object('equipment_updated',affected_count,'recommendations_created',inserted_count,'existing_evaluations_preserved',true,'plans_unchanged',true,'events_unchanged',true)::text,true);
end $$;
select current_setting('labcontrol.risk_backfill_result')::jsonb as result;
commit;

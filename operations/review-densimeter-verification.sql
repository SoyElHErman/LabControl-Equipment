-- psql -v actor_id=<authorized administrator/editor UUID> -f this_file
-- Limited to documented daily verification for assets 148 and 178.
-- Never edits maintenance assessments, combined service plans or execution history.
begin;
select set_config('request.jwt.claim.sub', :'actor_id', true);
set local role authenticated;
do $$
declare
  candidate record; revised_id uuid; reviewed_input jsonb;
  applied integer:=0; original_ids uuid[]; original_hash text;
  plan_keys text[]; plan_hash text; event_hash text; equipment_hash text;
  reference_url text:='https://download.anton-paar.com/softwareupdate/DownloadKey=DMA_DMA_2.93.pdf';
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  select array_agg(id order by id),md5(coalesce(string_agg(to_jsonb(a)::text,'|' order by id),'')) into original_ids,original_hash from public.equipment_risk_assessments a;
  select array_agg(jsonb_build_array(equipment_id,service_type)::text),md5(coalesce(string_agg(to_jsonb(s)::text,'|' order by equipment_id,service_type),'')) into plan_keys,plan_hash from public.service_plans s;
  select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) into event_hash from public.equipment_events e;
  select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) into equipment_hash from public.equipments e;
  for candidate in
    select a.*,e.asset_tag,e.name,e.notes from public.equipment_risk_assessments a join public.equipments e on e.id=a.equipment_id
    where a.kind='verification' and a.input->>'generation_method'='reuse-maintenance-questionnaire-v2'
      and e.asset_tag in ('148','178') and e.name ~* 'DMA (4100|4500)' and e.notes ~* 'Frecuencia verificacion: Diario'
      and not exists(select 1 from public.equipment_risk_assessments r where r.input->>'reviewed_assessment_id'=a.id::text and r.status='approved' and r.applied_at is not null)
    order by e.asset_tag
  loop
    perform 1 from public.equipments where id=candidate.equipment_id for update;
    if exists(select 1 from public.service_plans where equipment_id=candidate.equipment_id and service_type='Verificación interna') then
      raise exception 'Ya existe un plan de verificación para %. Revisar antes de reemplazarlo.',candidate.asset_tag;
    end if;
    reviewed_input:=jsonb_build_object(
      'answers',candidate.input->'answers','context',candidate.input->>'context',
      'applicable','yes','requirement','required','maxInterval',1,'additionalCheck','risk','exemptionEvidence','',
      'requirementRef','Matriz original de equipos: Frecuencia verificacion = Diario. Manual Anton Paar DMA 4100/4500/5000 M, cap. 8.2.1, PDF p.25: ' || reference_url,
      'historyRef','Historial general declarado por el responsable en evaluación ' || (candidate.input->>'source_maintenance_assessment_id') || '. No se aportó bitácora de verificaciones ni se acreditan dos controles de verificación conformes. La frecuencia diaria se adopta por exigencia documentada, no por ampliación basada en estabilidad.',
      'evidence','La matriz original declara control diario para este equipo. El manual de la familia DMA M recomienda un control con agua o patrón antes de iniciar las mediciones de cada día. Se conserva además la regla interna de verificación antes de cada uso. Esta decisión aprueba solamente la frecuencia: no acredita controles ejecutados, certificados ni aptitud metrológica.',
      'reviewed_assessment_id',candidate.id,
      'basis_maintenance_assessment_id',candidate.input->>'source_maintenance_assessment_id',
      'generation_method','technical-review-densimeter-verification-v1',
      'review_scope','Frequency only; documented daily requirement. No maintenance changes. No execution assumed.',
      'review_reference',reference_url
    );
    if not coalesce((public.calculate_equipment_risk('verification',reviewed_input)->>'approvable')::boolean,false) then raise exception 'La revisión de % no es aprobable',candidate.asset_tag; end if;
    insert into public.equipment_risk_assessments(equipment_id,kind,input,result,plan_type,policy_version)
      values(candidate.equipment_id,'verification',reviewed_input,'{}','Verificación interna','HG-RISK-2') returning id into revised_id;
    perform public.approve_equipment_risk(revised_id,1,
      'Revisión autorizada de frecuencia: matriz original y manual del fabricante sustentan verificación diaria, además de antes de cada uso. No se usa el mantenimiento como evidencia de verificación ni se declara realizada una verificación. Sin registro de ejecución reciente, el primer control se exige hoy. No cambia el mantenimiento preventivo.',
      (current_date+interval '1 year')::date,true,current_date);
    applied:=applied+1;
  end loop;
  if original_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(a)::text,'|' order by id),'')) from public.equipment_risk_assessments a where id=any(coalesce(original_ids,'{}'::uuid[]))) then raise exception 'Se alteró una evaluación previa'; end if;
  if plan_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(s)::text,'|' order by equipment_id,service_type),'')) from public.service_plans s where jsonb_build_array(equipment_id,service_type)::text=any(coalesce(plan_keys,'{}'::text[]))) then raise exception 'Se alteró un plan previo'; end if;
  if event_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) from public.equipment_events e)
    or equipment_hash is distinct from (select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) from public.equipments e)
    then raise exception 'Se alteró el inventario o historial de ejecuciones'; end if;
  perform set_config('labcontrol.density_review_result',jsonb_build_object('approved_and_applied',applied,'existing_assessments_preserved',true,'existing_plans_preserved',true,'execution_history_preserved',true)::text,true);
end $$;
select current_setting('labcontrol.density_review_result')::jsonb as result;
commit;

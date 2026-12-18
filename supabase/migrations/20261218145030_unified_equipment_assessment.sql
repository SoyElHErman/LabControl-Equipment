-- Preserve HG-RISK-1 revisions; new submissions use a single shared questionnaire.
alter table public.equipment_risk_assessments drop constraint equipment_risk_assessments_policy_version_check;
alter table public.equipment_risk_assessments add constraint equipment_risk_assessments_policy_version_check check (policy_version in ('HG-RISK-1','HG-RISK-2'));
alter table public.equipment_risk_assessments alter column policy_version set default 'HG-RISK-2';
alter table public.equipment_risk_assessments add column batch_id uuid;
create index equipment_risk_batch_idx on public.equipment_risk_assessments(batch_id) where batch_id is not null;
alter table public.service_plans add column before_each_use boolean not null default false;

alter function public.calculate_equipment_risk(text,jsonb) rename to calculate_equipment_risk_v1;
create function public.calculate_equipment_risk(p_kind text,p_input jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare r jsonb; interval_days integer; ready boolean;
begin
  r:=public.calculate_equipment_risk_v1(p_kind,p_input) || '{"version":"HG-RISK-2"}'::jsonb;
  if p_kind<>'verification' then return r; end if;
  r:=r || '{"beforeEachUse":true}'::jsonb;
  if not (r->>'complete')::boolean then return r; end if;
  interval_days:=case (r->>'band')::int when 0 then null when 1 then 7 when 2 then 7 else 1 end;
  if (p_input->'answers'->>'impact')::int>=4 then interval_days:=1; end if;
  if p_input->>'additionalCheck'='weekly' then interval_days:=least(coalesce(interval_days,7),7); end if;
  if p_input->>'requirement'='required' and coalesce(p_input->>'maxInterval','') ~ '^[1-9][0-9]{0,4}$' then
    interval_days:=least(coalesce(interval_days,7),(p_input->>'maxInterval')::int,7);
  end if;
  ready:=(r->>'approvable')::boolean and p_input->>'applicable'='yes';
  return r || jsonb_build_object('approvable',coalesce(ready,false),'mode',case when interval_days is null then 'before_use' else 'periodic' end,'value',interval_days,'unit','days');
end $$;
revoke all on function public.calculate_equipment_risk(text,jsonb) from public,anon;
grant execute on function public.calculate_equipment_risk(text,jsonb) to authenticated;

create function public.submit_equipment_risk_batch(p_equipment_id text,p_answers jsonb,p_context text,p_disciplines jsonb)
returns uuid language plpgsql security invoker set search_path='' as $$
declare batch uuid:=gen_random_uuid(); kind_name text; part jsonb; questionnaire jsonb;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  if jsonb_typeof(p_answers)<>'object' or length(trim(coalesce(p_context,'')))=0 or jsonb_typeof(p_disciplines)<>'array' or jsonb_array_length(p_disciplines)<>4 then raise exception 'Completa el cuestionario común y las cuatro disciplinas'; end if;
  perform 1 from public.equipments where id=p_equipment_id for update;
  if not found then raise exception 'Equipo no encontrado'; end if;
  foreach kind_name in array array['maintenance','verification','calibration','qualification'] loop
    if (select count(*) from jsonb_array_elements(p_disciplines) as d where d->>'kind'=kind_name)<>1 then raise exception 'Cada disciplina debe aparecer una vez'; end if;
    select d into part from jsonb_array_elements(p_disciplines) as d where d->>'kind'=kind_name;
    questionnaire:=(part->'input') || jsonb_build_object('answers',p_answers,'context',trim(p_context));
    if not (public.calculate_equipment_risk(kind_name,questionnaire)->>'complete')::boolean then raise exception 'Responde los nueve criterios del equipo'; end if;
    if kind_name='verification' then questionnaire:=questionnaire || '{"applicable":"yes"}'::jsonb; end if;
    insert into public.equipment_risk_assessments(equipment_id,kind,input,result,plan_type,policy_version,batch_id)
      values(p_equipment_id,kind_name,questionnaire,'{}',part->>'plan_type','HG-RISK-2',batch);
  end loop;
  return batch;
end $$;
revoke all on function public.submit_equipment_risk_batch(text,jsonb,text,jsonb) from public,anon;
grant execute on function public.submit_equipment_risk_batch(text,jsonb,text,jsonb) to authenticated;

-- Preserve combined calibration/maintenance rules; never retire one side silently.
create or replace function public.guard_equipment_risk() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare expected jsonb; other_limit integer;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') or auth.uid() is null then raise exception 'Acceso denegado'; end if;
  if TG_OP='INSERT' then
    if new.policy_version<>'HG-RISK-2' then raise exception 'Registra la nueva revisión con HG-RISK-2'; end if;
    new.created_by:=auth.uid(); new.created_at:=now(); new.status:='submitted';
    new.approved_by:=null; new.approved_at:=null; new.decision:=null; new.applied_at:=null; new.applied_snapshot:=null;
    new.result:=public.calculate_equipment_risk(new.kind,new.input);
    if not (new.result->>'complete')::boolean then raise exception 'Completa todos los criterios'; end if;
    if length(trim(new.plan_type))=0 or length(new.plan_type)>150 then raise exception 'Servicio no válido'; end if;
    if new.kind='maintenance' and new.plan_type !~* 'mant|preventivo|proveedor' then raise exception 'Servicio preventivo no válido'; end if;
    if new.kind='calibration' and new.plan_type !~* 'calibr' then raise exception 'Servicio de calibración no válido'; end if;
    if new.kind='qualification' and new.plan_type<>'Calificación' then raise exception 'Servicio de calificación no válido'; end if;
    if new.kind='verification' and new.plan_type !~* 'verifica|monitoreo' then raise exception 'Servicio de verificación no válido'; end if;
    select coalesce(jsonb_agg(to_jsonb(s) order by s.service_type),'[]') into new.plan_snapshot
      from public.service_plans s where s.equipment_id=new.equipment_id and (s.service_type=new.plan_type or (new.kind='maintenance' and s.service_type ~* 'mant|preventivo|proveedor'));
  else
    if current_setting('labcontrol.risk_review_id',true) is distinct from old.id::text then raise exception 'Usa la función de aprobación'; end if;
    if old.status<>'submitted' or new.status<>'approved' or new.input is distinct from old.input or new.result is distinct from old.result
      or new.kind<>old.kind or new.equipment_id<>old.equipment_id or new.plan_snapshot<>old.plan_snapshot or new.plan_type<>old.plan_type
      or new.created_by<>old.created_by or new.created_at<>old.created_at then raise exception 'La evaluación es inmutable. Registra una nueva revisión.'; end if;
    if old.kind='verification' and old.policy_version<>'HG-RISK-2' then raise exception 'Reevalúa la verificación con el cuestionario unificado'; end if;
    expected:=public.calculate_equipment_risk(old.kind,old.input);
    if not (expected->>'approvable')::boolean then raise exception 'Falta evidencia para aprobar'; end if;
    if new.decision->>'mode' is distinct from expected->>'mode' or new.decision->>'unit' is distinct from expected->>'unit' then raise exception 'Decisión no válida'; end if;
    if length(trim(coalesce(new.decision->>'reason','')))<10 or new.review_due is null or new.review_due<=current_date then raise exception 'Indica fundamento (mínimo 10 caracteres) y fecha de revisión futura'; end if;
    if old.kind='verification' and new.decision->>'beforeEachUse' is distinct from 'true' then raise exception 'La verificación antes de cada uso es obligatoria'; end if;
    if expected->>'mode'='before_use' and new.decision->>'value' is not null then raise exception 'El control antes de cada uso no tiene intervalo calendario'; end if;
    if expected->>'mode'='periodic' then
      if coalesce(new.decision->>'value','') !~ '^[1-9][0-9]{0,4}$' then raise exception 'Intervalo no válido'; end if;
      if (new.decision->>'value')::int>(expected->>'value')::int then raise exception 'No se puede superar la recomendación sin una nueva evaluación técnica'; end if;
    end if;
    if new.applied_at is not null and old.plan_type ~* 'calibr' and old.plan_type ~* 'mant|preventivo|proveedor' then
      if new.decision->>'mode'='none' then raise exception 'Servicio combinado: separa calibración y mantenimiento antes de aplicar una exención'; end if;
      select (a.decision->>'value')::integer into other_limit from public.equipment_risk_assessments a
        where a.equipment_id=old.equipment_id and a.plan_type=old.plan_type and a.kind<>old.kind
          and a.kind in ('maintenance','calibration') and a.status='approved' and a.decision->>'mode'='periodic'
          and a.review_due>=current_date order by a.approved_at desc limit 1;
      if other_limit is not null and (new.decision->>'value')::int>other_limit then raise exception 'El intervalo supera el aprobado para la otra disciplina del servicio combinado. Separa las reglas o revisa ambas evaluaciones.'; end if;
    end if;
  end if;
  return new;
end $$;

create or replace function public.approve_equipment_risk(p_id uuid,p_value integer,p_reason text,p_review_due date,p_apply boolean default false,p_next_due date default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare a public.equipment_risk_assessments%rowtype; recommendation jsonb; snapshot jsonb; after_snapshot jsonb; decision_payload jsonb; plan public.service_plans%rowtype; extension boolean;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  select * into a from public.equipment_risk_assessments where id=p_id for update;
  if not found or a.status<>'submitted' then raise exception 'La evaluación ya fue revisada o no existe'; end if;
  perform 1 from public.equipments where id=a.equipment_id for update;
  if a.kind='verification' and a.policy_version<>'HG-RISK-2' then raise exception 'Reevalúa la verificación con el cuestionario unificado'; end if;
  recommendation:=public.calculate_equipment_risk(a.kind,a.input);
  if not coalesce((recommendation->>'approvable')::boolean,false) then raise exception 'Falta evidencia para aprobar'; end if;
  if recommendation->>'mode'='periodic' and (p_value is null or p_value<=0 or p_value>(recommendation->>'value')::int) then raise exception 'El intervalo aprobado debe ser positivo y no superar la recomendación'; end if;
  if length(trim(coalesce(p_reason,'')))<10 or p_review_due is null or p_review_due<=current_date then raise exception 'Indica fundamento (mínimo 10 caracteres) y fecha de revisión futura'; end if;
  select coalesce(jsonb_agg(to_jsonb(s) order by s.service_type),'[]') into snapshot from public.service_plans s
    where s.equipment_id=a.equipment_id and (s.service_type=a.plan_type or (a.kind='maintenance' and s.service_type ~* 'mant|preventivo|proveedor'));
  if a.policy_version='HG-RISK-1' and not exists(select 1 from jsonb_array_elements(snapshot) s where (s->>'before_each_use')::boolean) then
    select coalesce(jsonb_agg(s-'before_each_use'),'[]') into snapshot from jsonb_array_elements(snapshot) s;
  end if;
  if snapshot<>a.plan_snapshot then raise exception 'El plan cambió desde la evaluación. Registra una nueva revisión antes de aprobar.'; end if;
  select * into plan from public.service_plans where equipment_id=a.equipment_id and service_type=a.plan_type;
  extension:=plan.equipment_id is not null and not plan.is_suspended and recommendation->>'mode'='periodic'
    and (case when recommendation->>'unit'='days' then p_value::numeric else p_value*365.0/12 end) > coalesce(plan.frequency_days::numeric,plan.frequency_months*365.0/12);
  if extension and ((a.input->'answers'->>'history')::int<>1 or length(trim(coalesce(a.input->>'historyRef','')))=0) then raise exception 'Ampliar la frecuencia vigente exige al menos dos ciclos conformes documentados'; end if;
  decision_payload:=jsonb_build_object('value',case when recommendation->>'mode'<>'periodic' then null else p_value end,'unit',recommendation->>'unit','mode',recommendation->>'mode','reason',trim(p_reason),'beforeEachUse',a.kind='verification');
  if p_apply then
    if recommendation->>'mode'='before_use' then
      insert into public.service_plans(equipment_id,service_type,frequency_months,frequency_days,next_due,is_suspended,before_each_use)
        values(a.equipment_id,a.plan_type,12,null,null,false,true)
        on conflict(equipment_id,service_type) do update set frequency_days=null,next_due=null,is_suspended=false,before_each_use=true;
    elsif recommendation->>'mode'='periodic' then
      if p_next_due is null then raise exception 'Indica próximo vencimiento'; end if;
      if plan.last_done is not null and p_next_due<=plan.last_done then raise exception 'El vencimiento debe ser posterior a la última ejecución'; end if;
      if plan.last_done is not null and p_next_due>(case when recommendation->>'unit'='days' then plan.last_done+p_value else (plan.last_done+make_interval(months=>p_value))::date end) then raise exception 'El vencimiento supera el intervalo aprobado desde la última ejecución'; end if;
      if a.kind='maintenance' then update public.service_plans set is_suspended=true where equipment_id=a.equipment_id and service_type='No requiere mantenimiento'; end if;
      insert into public.service_plans(equipment_id,service_type,frequency_months,frequency_days,next_due,is_suspended,before_each_use)
        values(a.equipment_id,a.plan_type,case when recommendation->>'unit'='months' then p_value else 12 end,case when recommendation->>'unit'='days' then p_value else null end,p_next_due,false,a.kind='verification')
        on conflict(equipment_id,service_type) do update set frequency_months=excluded.frequency_months,frequency_days=excluded.frequency_days,next_due=excluded.next_due,is_suspended=false,before_each_use=excluded.before_each_use;
    else
      update public.service_plans set is_suspended=true where equipment_id=a.equipment_id
        and (service_type=a.plan_type or (a.kind='maintenance' and service_type ~* 'mant|preventivo|proveedor'));
      if a.kind='maintenance' then
        insert into public.service_plans(equipment_id,service_type,contract,is_suspended) values(a.equipment_id,'No requiere mantenimiento',trim(p_reason),false)
          on conflict(equipment_id,service_type) do update set contract=excluded.contract,is_suspended=false;
      end if;
    end if;
    select coalesce(jsonb_agg(to_jsonb(s) order by s.service_type),'[]') into after_snapshot from public.service_plans s
      where s.equipment_id=a.equipment_id and (s.service_type=a.plan_type or (a.kind='maintenance' and s.service_type ~* 'mant|preventivo|proveedor'));
  end if;
  perform set_config('labcontrol.risk_review_id',p_id::text,true);
  update public.equipment_risk_assessments set status='approved',decision=decision_payload,approved_by=auth.uid(),approved_at=now(),review_due=p_review_due,
    applied_at=case when p_apply then now() else null end,applied_snapshot=after_snapshot where id=p_id;
  perform set_config('labcontrol.risk_review_id','',true);
  return p_id;
end $$;
revoke all on function public.approve_equipment_risk(uuid,integer,text,date,boolean,date) from public,anon;
grant execute on function public.approve_equipment_risk(uuid,integer,text,date,boolean,date) to authenticated;

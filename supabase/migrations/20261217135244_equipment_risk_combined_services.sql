-- Preserve combined calibration/maintenance rules; never retire one side silently.
create or replace function public.guard_equipment_risk() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare expected jsonb; other_limit integer;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') or auth.uid() is null then raise exception 'Acceso denegado'; end if;
  if TG_OP='INSERT' then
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
    expected:=public.calculate_equipment_risk(old.kind,old.input);
    if not (expected->>'approvable')::boolean then raise exception 'Falta evidencia para aprobar'; end if;
    if new.decision->>'mode' is distinct from expected->>'mode' or new.decision->>'unit' is distinct from expected->>'unit' then raise exception 'Decisión no válida'; end if;
    if length(trim(coalesce(new.decision->>'reason','')))<10 or new.review_due is null or new.review_due<=current_date then raise exception 'Indica fundamento (mínimo 10 caracteres) y fecha de revisión futura'; end if;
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

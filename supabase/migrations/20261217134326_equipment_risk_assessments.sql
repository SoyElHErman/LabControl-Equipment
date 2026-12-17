-- Additive only: existing dates, frequencies and history are not changed.
alter table public.service_plans add column if not exists frequency_days integer check (frequency_days > 0);
alter table public.service_plans add column if not exists is_suspended boolean not null default false;

create table public.equipment_risk_assessments (
  id uuid primary key default gen_random_uuid(),
  equipment_id text not null references public.equipments(id) on delete cascade,
  kind text not null check (kind in ('maintenance','verification','calibration','qualification')),
  policy_version text not null default 'HG-RISK-1' check (policy_version = 'HG-RISK-1'),
  input jsonb not null,
  result jsonb not null,
  plan_type text not null,
  plan_snapshot jsonb not null default '[]',
  status text not null default 'submitted' check (status in ('submitted','approved')),
  decision jsonb,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  approved_by uuid references public.profiles(id),
  approved_at timestamptz,
  review_due date,
  applied_at timestamptz,
  applied_snapshot jsonb
);
create index equipment_risk_equipment_kind_idx on public.equipment_risk_assessments(equipment_id,kind,created_at desc);
create index equipment_risk_created_by_idx on public.equipment_risk_assessments(created_by);
create index equipment_risk_approved_by_idx on public.equipment_risk_assessments(approved_by);
alter table public.equipment_risk_assessments enable row level security;
create policy risk_read on public.equipment_risk_assessments for select to authenticated
using ((select private.current_access_level()) is not null);
create policy risk_insert on public.equipment_risk_assessments for insert to authenticated
with check ((select private.current_access_level()) in ('admin','editor') and created_by = (select auth.uid()));
create policy risk_review on public.equipment_risk_assessments for update to authenticated
using ((select private.current_access_level()) in ('admin','editor') and status = 'submitted')
with check ((select private.current_access_level()) in ('admin','editor') and status = 'approved');
grant select,insert on public.equipment_risk_assessments to authenticated;
grant update(status,decision,approved_by,approved_at,review_due,applied_at,applied_snapshot) on public.equipment_risk_assessments to authenticated;

-- Canonical calculation on the server. Frontend keeps the explanatory breakdown.
create function public.calculate_equipment_risk(p_kind text, p_input jsonb) returns jsonb
language plpgsql immutable security invoker set search_path = '' as $$
declare
  keys text[] := array['use','redundancy','impact','wear','history','detection','environment','tolerance','changes'];
  weights integer[]; bands integer[]; points integer := 0; maximum integer := 0;
  v integer; score integer; band integer; proposed integer; i integer; unit text;
  ready boolean := true; mode text := 'periodic';
begin
  case p_kind
    when 'maintenance' then weights:=array[3,2,4,4,3,2,3,1,1]; bands:=array[24,12,6,3]; unit:='months';
    when 'verification' then weights:=array[3,1,4,2,3,5,2,3,2]; bands:=array[30,7,1,1]; unit:='days';
    when 'calibration' then weights:=array[2,1,5,3,4,4,2,5,2]; bands:=array[24,12,6,3]; unit:='months';
    when 'qualification' then weights:=array[1,1,4,2,3,3,2,4,5]; bands:=array[36,24,12,6]; unit:='months';
    else raise exception 'Disciplina desconocida';
  end case;
  for i in 1..9 loop
    if coalesce(p_input->'answers'->>keys[i], '') !~ '^[1-5]$' then
      return jsonb_build_object('complete',false,'approvable',false,'score',null,'version','HG-RISK-1');
    end if;
    v := (p_input->'answers'->>keys[i])::integer;
    points := points + (v-1)*weights[i]; maximum := maximum + 4*weights[i];
  end loop;
  score := round(100.0*points/maximum);
  band := case when score>=75 then 3 when score>=50 then 2 when score>=25 then 1 else 0 end;
  proposed := bands[band+1];
  if p_kind='verification' and (p_input->'answers'->>'impact')::int>=4 then proposed:=1; end if;
  if p_kind<>'verification' and (p_input->'answers'->>'history')::int>=4 then proposed:=least(proposed,6); end if;
  if p_kind<>'verification' and (p_input->'answers'->>'history')::int<>1 then proposed:=least(proposed,12); end if;
  if coalesce(p_input->>'requirement','') not in ('none','required') then ready:=false; end if;
  if p_input->>'requirement'='required' then
    if coalesce(p_input->>'maxInterval','') !~ '^[1-9][0-9]{0,4}$' or length(trim(coalesce(p_input->>'requirementRef','')))=0 then ready:=false;
    else proposed:=least(proposed,(p_input->>'maxInterval')::integer); end if;
  end if;
  if p_input->>'applicable'='no' then
    mode:='none'; proposed:=null;
    if p_input->>'requirement'<>'none' or length(trim(coalesce(p_input->>'exemptionEvidence','')))=0
      or (p_input->'answers'->>'impact')::int>2
      or (p_kind='maintenance' and (p_input->'answers'->>'wear')::int<>1)
      or (p_kind='calibration' and (p_input->'answers'->>'tolerance')::int<>1) then ready:=false; end if;
  elsif coalesce(p_input->>'applicable','')<>'yes' then ready:=false; end if;
  if length(trim(coalesce(p_input->>'evidence','')))=0 then ready:=false; end if;
  if p_input->'answers'->>'history'='1' and length(trim(coalesce(p_input->>'historyRef','')))=0 then ready:=false; end if;
  return jsonb_build_object('complete',true,'approvable',ready,'score',score,'band',band,'value',proposed,'unit',unit,'mode',mode,'version','HG-RISK-1');
end $$;
revoke all on function public.calculate_equipment_risk(text,jsonb) from public,anon;
grant execute on function public.calculate_equipment_risk(text,jsonb) to authenticated;

create function public.guard_equipment_risk() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare expected jsonb;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') or auth.uid() is null then raise exception 'Acceso denegado'; end if;
  if TG_OP='INSERT' then
    new.created_by:=auth.uid(); new.created_at:=now(); new.status:='submitted';
    new.approved_by:=null; new.approved_at:=null; new.decision:=null; new.applied_at:=null; new.applied_snapshot:=null;
    new.result:=public.calculate_equipment_risk(new.kind,new.input);
    if not (new.result->>'complete')::boolean then raise exception 'Completa todos los criterios'; end if;
    if length(trim(new.plan_type))=0 or length(new.plan_type)>150 then raise exception 'Servicio no válido'; end if;
    if new.kind='maintenance' and new.plan_type !~* 'mant|preventivo|proveedor' then raise exception 'Servicio preventivo no válido'; end if;
    if new.kind='calibration' and new.plan_type<>'Calibración' then raise exception 'Servicio de calibración no válido'; end if;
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
    new.approved_by:=auth.uid(); new.approved_at:=now();
  end if;
  return new;
end $$;
revoke all on function public.guard_equipment_risk() from public,anon;
grant execute on function public.guard_equipment_risk() to authenticated;
create trigger equipment_risk_guard before insert or update on public.equipment_risk_assessments for each row execute function public.guard_equipment_risk();

create function public.approve_equipment_risk(p_id uuid,p_value integer,p_reason text,p_review_due date,p_apply boolean default false,p_next_due date default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare a public.equipment_risk_assessments%rowtype; recommendation jsonb; snapshot jsonb; after_snapshot jsonb; decision_payload jsonb; plan public.service_plans%rowtype; extension boolean;
begin
  if coalesce((select private.current_access_level()),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  select * into a from public.equipment_risk_assessments where id=p_id for update;
  if not found or a.status<>'submitted' then raise exception 'La evaluación ya fue revisada o no existe'; end if;
  perform 1 from public.equipments where id=a.equipment_id for update;
  recommendation:=public.calculate_equipment_risk(a.kind,a.input);
  if not coalesce((recommendation->>'approvable')::boolean,false) then raise exception 'Falta evidencia para aprobar'; end if;
  if recommendation->>'mode'='periodic' and (p_value is null or p_value<=0 or p_value>(recommendation->>'value')::int) then raise exception 'El intervalo aprobado debe ser positivo y no superar la recomendación'; end if;
  if length(trim(coalesce(p_reason,'')))<10 or p_review_due is null or p_review_due<=current_date then raise exception 'Indica fundamento (mínimo 10 caracteres) y fecha de revisión futura'; end if;
  select coalesce(jsonb_agg(to_jsonb(s) order by s.service_type),'[]') into snapshot from public.service_plans s
    where s.equipment_id=a.equipment_id and (s.service_type=a.plan_type or (a.kind='maintenance' and s.service_type ~* 'mant|preventivo|proveedor'));
  if snapshot<>a.plan_snapshot then raise exception 'El plan cambió desde la evaluación. Registra una nueva revisión antes de aprobar.'; end if;
  select * into plan from public.service_plans where equipment_id=a.equipment_id and service_type=a.plan_type;
  extension:=plan.equipment_id is not null and not plan.is_suspended and recommendation->>'mode'='periodic'
    and (case when recommendation->>'unit'='days' then p_value::numeric else p_value*365.0/12 end) > coalesce(plan.frequency_days::numeric,plan.frequency_months*365.0/12);
  if extension and ((a.input->'answers'->>'history')::int<>1 or length(trim(coalesce(a.input->>'historyRef','')))=0) then raise exception 'Ampliar la frecuencia vigente exige al menos dos ciclos conformes documentados'; end if;
  decision_payload:=jsonb_build_object('value',case when recommendation->>'mode'='none' then null else p_value end,'unit',recommendation->>'unit','mode',recommendation->>'mode','reason',trim(p_reason));
  if p_apply then
    if recommendation->>'mode'='periodic' then
      if p_next_due is null then raise exception 'Indica próximo vencimiento'; end if;
      if plan.last_done is not null and p_next_due<=plan.last_done then raise exception 'El vencimiento debe ser posterior a la última ejecución'; end if;
      if plan.last_done is not null and p_next_due>(case when recommendation->>'unit'='days' then plan.last_done+p_value else (plan.last_done+make_interval(months=>p_value))::date end) then raise exception 'El vencimiento supera el intervalo aprobado desde la última ejecución'; end if;
      if a.kind='maintenance' then update public.service_plans set is_suspended=true where equipment_id=a.equipment_id and service_type='No requiere mantenimiento'; end if;
      insert into public.service_plans(equipment_id,service_type,frequency_months,frequency_days,next_due,is_suspended)
        values(a.equipment_id,a.plan_type,case when recommendation->>'unit'='months' then p_value else 12 end,case when recommendation->>'unit'='days' then p_value else null end,p_next_due,false)
        on conflict(equipment_id,service_type) do update set frequency_months=excluded.frequency_months,frequency_days=excluded.frequency_days,next_due=excluded.next_due,is_suspended=false;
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

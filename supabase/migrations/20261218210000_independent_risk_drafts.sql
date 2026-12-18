-- Additive workflow: approved assessments and service plans are never rewritten.
create table public.equipment_risk_drafts (
  equipment_id text not null references public.equipments(id) on delete cascade,
  kind text not null check (kind in ('maintenance','verification','calibration','qualification')),
  input jsonb not null default '{}',
  plan_type text not null,
  revision integer not null default 1,
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  submitted_id uuid references public.equipment_risk_assessments(id),
  submitted_revision integer,
  primary key(equipment_id,kind)
);
create index equipment_risk_drafts_updated_by_idx on public.equipment_risk_drafts(updated_by);
create index equipment_risk_drafts_submitted_idx on public.equipment_risk_drafts(submitted_id);
alter table public.equipment_risk_drafts enable row level security;
create policy risk_drafts_read on public.equipment_risk_drafts for select to authenticated
using ((select private.current_access_level()) is not null);
revoke all on public.equipment_risk_drafts from anon,authenticated;
grant select on public.equipment_risk_drafts to authenticated;

-- Only these bounded RPCs can write drafts; optimistic revision avoids lost edits.
create function public.save_equipment_risk_draft(p_equipment_id text,p_kind text,p_input jsonb,p_plan_type text,p_expected_revision integer)
returns public.equipment_risk_drafts language plpgsql security definer set search_path='' as $$
declare d public.equipment_risk_drafts%rowtype;
begin
  if auth.uid() is null or coalesce(private.current_access_level(),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  if p_kind is null or p_kind not in ('maintenance','verification','calibration','qualification') or p_input is null or jsonb_typeof(p_input)<>'object'
    or length(p_input::text)>100000 or length(trim(coalesce(p_plan_type,''))) not between 1 and 150 then raise exception 'Borrador no válido'; end if;
  perform 1 from public.equipments where id=p_equipment_id for update;
  if not found then raise exception 'Equipo no encontrado'; end if;
  select * into d from public.equipment_risk_drafts where equipment_id=p_equipment_id and kind=p_kind for update;
  if coalesce(d.revision,0) is distinct from p_expected_revision then raise exception 'Otro usuario actualizó este borrador. Cierra y vuelve a abrir la evaluación antes de guardar.'; end if;
  if d.revision is not null and d.input=p_input and d.plan_type=p_plan_type then return d; end if;
  insert into public.equipment_risk_drafts(equipment_id,kind,input,plan_type,updated_by)
    values(p_equipment_id,p_kind,p_input,p_plan_type,auth.uid())
    on conflict(equipment_id,kind) do update set input=excluded.input,plan_type=excluded.plan_type,
      revision=equipment_risk_drafts.revision+1,updated_by=auth.uid(),updated_at=now()
    returning * into d;
  return d;
end $$;
revoke all on function public.save_equipment_risk_draft(text,text,jsonb,text,integer) from public,anon;
grant execute on function public.save_equipment_risk_draft(text,text,jsonb,text,integer) to authenticated;

create function public.submit_equipment_risk_draft(p_equipment_id text,p_kind text,p_revision integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare d public.equipment_risk_drafts%rowtype; assessment_id uuid; r jsonb;
begin
  if auth.uid() is null or coalesce(private.current_access_level(),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  perform 1 from public.equipments where id=p_equipment_id for update;
  select * into d from public.equipment_risk_drafts where equipment_id=p_equipment_id and kind=p_kind for update;
  if not found or d.revision is distinct from p_revision then raise exception 'El borrador cambió. Vuelve a abrirlo antes de enviar.'; end if;
  if d.submitted_revision=d.revision and d.submitted_id is not null then return d.submitted_id; end if;
  r:=public.calculate_equipment_risk(p_kind,d.input);
  if not coalesce((r->>'complete')::boolean,false) or not coalesce((r->>'approvable')::boolean,false) then raise exception 'Completa las respuestas y requisitos pendientes antes de enviar a aprobación.'; end if;
  insert into public.equipment_risk_assessments(equipment_id,kind,input,result,plan_type,policy_version)
    values(p_equipment_id,p_kind,d.input,'{}',d.plan_type,'HG-RISK-2') returning id into assessment_id;
  update public.equipment_risk_drafts set submitted_id=assessment_id,submitted_revision=revision
    where equipment_id=p_equipment_id and kind=p_kind;
  return assessment_id;
end $$;
revoke all on function public.submit_equipment_risk_draft(text,text,integer) from public,anon;
grant execute on function public.submit_equipment_risk_draft(text,text,integer) to authenticated;
notify pgrst, 'reload schema';

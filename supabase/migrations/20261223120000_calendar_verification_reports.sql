-- Additive release: no existing assessments, service plans or equipment rows are rewritten.
alter table public.equipment_risk_assessments drop constraint equipment_risk_assessments_policy_version_check;
alter table public.equipment_risk_assessments add constraint equipment_risk_assessments_policy_version_check check(policy_version in ('HG-RISK-1','HG-RISK-2','HG-RISK-3'));
alter function public.calculate_equipment_risk(text,jsonb) rename to calculate_equipment_risk_v2;
create function public.calculate_equipment_risk(p_kind text,p_input jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare r jsonb; chosen integer; suggested integer; ready boolean;
begin
  if p_kind<>'verification' or coalesce(p_input->>'verificationPolicy','')<>'calendar-v3' then return public.calculate_equipment_risk_v2(p_kind,p_input); end if;
  r:=public.calculate_equipment_risk_v1(p_kind,p_input) || '{"version":"HG-RISK-3","beforeEachUse":false,"mode":"periodic","unit":"days"}'::jsonb;
  if not coalesce((r->>'complete')::boolean,false) then return r; end if;
  suggested:=case (r->>'band')::int when 0 then 30 when 1 then 7 when 2 then 7 else 1 end;
  if (p_input->'answers'->>'impact')::int>=4 then suggested:=1; end if;
  if coalesce(p_input->>'verificationFrequency','') in ('1','7','30') then chosen:=(p_input->>'verificationFrequency')::int; end if;
  ready:=coalesce((r->>'approvable')::boolean,false) and p_input->>'applicable'='yes' and chosen is not null;
  if chosen>suggested and length(trim(coalesce(p_input->>'frequencyReason','')))<10 then ready:=false; end if;
  if p_input->>'requirement'='required' and coalesce(p_input->>'maxInterval','') ~ '^[1-9][0-9]{0,4}$' and chosen>(p_input->>'maxInterval')::int then ready:=false; end if;
  return r || jsonb_build_object('value',coalesce(chosen,suggested),'suggestedValue',suggested,'approvable',coalesce(ready,false));
end $$;
revoke all on function public.calculate_equipment_risk(text,jsonb) from public,anon;
grant execute on function public.calculate_equipment_risk(text,jsonb) to authenticated;

-- Amend the established review workflow, retaining snapshot and combined-service protections.
do $$
declare definition text;
begin
  definition:=pg_get_functiondef('public.guard_equipment_risk()'::regprocedure);
  if position('new.policy_version<>''HG-RISK-2''' in definition)=0 then raise exception 'Unexpected risk guard; review migration'; end if;
  definition:=replace(definition,'new.policy_version<>''HG-RISK-2''','new.policy_version not in (''HG-RISK-2'',''HG-RISK-3'')');
  definition:=replace(definition,'new.result:=public.calculate_equipment_risk(new.kind,new.input);',
    'if (new.policy_version=''HG-RISK-3'') is distinct from (new.kind=''verification'' and coalesce(new.input->>''verificationPolicy'','''')=''calendar-v3'') then raise exception ''Política de verificación inconsistente''; end if; new.result:=public.calculate_equipment_risk(new.kind,new.input);');
  definition:=replace(definition,'old.policy_version<>''HG-RISK-2''','old.policy_version not in (''HG-RISK-2'',''HG-RISK-3'')');
  definition:=replace(definition,'old.kind=''verification'' and new.decision->>''beforeEachUse'' is distinct from ''true''',
    'old.kind=''verification'' and new.decision->>''beforeEachUse'' is distinct from (case when old.policy_version=''HG-RISK-3'' then ''false'' else ''true'' end)');
  definition:=replace(definition,'expected:=public.calculate_equipment_risk(old.kind,old.input);',
    'if old.policy_version=''HG-RISK-3'' and coalesce(new.decision->>''value'','''') not in (''1'',''7'',''30'') then raise exception ''Elige diaria, semanal o mensual''; end if; expected:=public.calculate_equipment_risk(old.kind,old.input);');
  execute definition;
  definition:=pg_get_functiondef('public.approve_equipment_risk(uuid,integer,text,date,boolean,date)'::regprocedure);
  definition:=replace(definition,'a.policy_version<>''HG-RISK-2''','a.policy_version not in (''HG-RISK-2'',''HG-RISK-3'')');
  definition:=replace(definition,'''beforeEachUse'',a.kind=''verification''','''beforeEachUse'',a.kind=''verification'' and a.policy_version<>''HG-RISK-3''');
  definition:=replace(definition,'p_next_due,false,a.kind=''verification'')','p_next_due,false,a.kind=''verification'' and a.policy_version<>''HG-RISK-3'')');
  definition:=replace(definition,'if extension and (','if extension and a.policy_version<>''HG-RISK-3'' and (');
  execute definition;
  definition:=pg_get_functiondef('public.submit_equipment_risk_draft(text,text,integer)'::regprocedure);
  definition:=replace(definition,'d.plan_type,''HG-RISK-2'')','d.plan_type,case when p_kind=''verification'' and d.input->>''verificationPolicy''=''calendar-v3'' then ''HG-RISK-3'' else ''HG-RISK-2'' end)');
  execute definition;
end $$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('equipment-reports','equipment-reports',false,20971520,array['application/pdf','image/jpeg','image/png']);
create table public.equipment_reports (
  id uuid primary key default gen_random_uuid(),
  equipment_id text not null references public.equipments(id),
  service_type text not null check(service_type in ('Mantenimiento','Calibración','Mantenimiento y calibración')),
  report_date date not null,
  file_name text not null check(length(file_name) between 1 and 255),
  storage_path text not null unique check(storage_path like equipment_id || '/%'),
  mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png')),
  byte_size integer not null check(byte_size between 1 and 20971520),
  notes text not null default '' check(length(notes)<=4000),
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);
create index equipment_reports_equipment_date_idx on public.equipment_reports(equipment_id,report_date desc,created_at desc);
create index equipment_reports_created_by_idx on public.equipment_reports(created_by);
alter table public.equipment_reports enable row level security;
grant select,insert on public.equipment_reports to authenticated;
create policy reports_read on public.equipment_reports for select to authenticated using ((select private.current_access_level()) is not null);
create policy reports_insert on public.equipment_reports for insert to authenticated with check ((select private.current_access_level()) in ('admin','editor') and created_by=(select auth.uid()));
create policy reports_storage_read on storage.objects for select to authenticated using(bucket_id='equipment-reports' and (select private.current_access_level()) is not null);
create policy reports_storage_insert on storage.objects for insert to authenticated with check(bucket_id='equipment-reports' and (select private.current_access_level()) in ('admin','editor') and exists(select 1 from public.equipments e where e.id=(storage.foldername(name))[1]));
-- Only unregistered uploads can be removed, e.g. after a metadata save failure.
create policy reports_storage_cleanup on storage.objects for delete to authenticated using(bucket_id='equipment-reports' and (select private.current_access_level()) in ('admin','editor') and owner_id=(select auth.uid())::text and not exists(select 1 from public.equipment_reports r where r.storage_path=name));
create function public.guard_equipment_report() returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if auth.uid() is null or coalesce(private.current_access_level(),'') not in ('admin','editor') then raise exception 'Acceso denegado'; end if;
  if not exists(select 1 from storage.objects s where s.bucket_id='equipment-reports' and s.name=new.storage_path and s.owner_id=auth.uid()::text
    and s.metadata->>'mimetype'=new.mime_type and (s.metadata->>'size')::bigint=new.byte_size) then raise exception 'Sube el archivo antes de registrar el reporte'; end if;
  new.created_by:=auth.uid(); new.created_at:=now(); return new;
end $$;
revoke all on function public.guard_equipment_report() from public,anon;
create trigger equipment_report_guard before insert on public.equipment_reports for each row execute function public.guard_equipment_report();
notify pgrst,'reload schema';

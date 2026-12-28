-- Storage metadata fixtures only, no real uploads. Every row is rolled back.
begin;
insert into public.app_user_invites(email,name,access_level) values('report-rls-test@example.invalid','Report RLS rollback test','editor');
insert into auth.users(id,email) values('819e09d2-5550-4456-9692-084548679a10','report-rls-test@example.invalid');
insert into public.equipments(id,asset_tag,name,type) values('report-rls-rollback','report-rls-rollback','Name differs from storage folder','Otro');
set local role authenticated;
select set_config('request.jwt.claim.sub','819e09d2-5550-4456-9692-084548679a10',true);
-- Exercise the actual INSERT policy as the editor, not as the database owner.
insert into storage.objects(bucket_id,name,owner_id,metadata)
values('equipment-reports','report-rls-rollback/editor.pdf','819e09d2-5550-4456-9692-084548679a10','{"mimetype":"application/pdf","size":16}');
insert into public.equipment_reports(equipment_id,service_type,report_date,file_name,storage_path,mime_type,byte_size)
values('report-rls-rollback','Mantenimiento',current_date,'editor.pdf','report-rls-rollback/editor.pdf','application/pdf',16);
do $$
begin
  if (select count(*) from public.equipment_reports where equipment_id='report-rls-rollback')<>1 then raise exception 'Editor cannot register uploaded report'; end if;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('equipment-reports','nonexistent-equipment/no.pdf','819e09d2-5550-4456-9692-084548679a10');
    raise exception 'Unknown equipment upload accepted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.profiles set access_level='admin' where id='819e09d2-5550-4456-9692-084548679a10';
set local role authenticated;
insert into storage.objects(bucket_id,name,owner_id,metadata)
values('equipment-reports','report-rls-rollback/admin.pdf','819e09d2-5550-4456-9692-084548679a10','{"mimetype":"application/pdf","size":16}');
insert into public.equipment_reports(equipment_id,service_type,report_date,file_name,storage_path,mime_type,byte_size)
values('report-rls-rollback','Calibración',current_date,'admin.pdf','report-rls-rollback/admin.pdf','application/pdf',16);
reset role;
update public.profiles set access_level='viewer' where id='819e09d2-5550-4456-9692-084548679a10';
set local role authenticated;
do $$
begin
  if (select count(*) from public.equipment_reports where equipment_id='report-rls-rollback')<>2 then raise exception 'Viewer cannot read report history'; end if;
  if (select count(*) from storage.objects where bucket_id='equipment-reports' and name like 'report-rls-rollback/%')<>2 then raise exception 'Viewer cannot access private reports'; end if;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('equipment-reports','report-rls-rollback/viewer.pdf','819e09d2-5550-4456-9692-084548679a10');
    raise exception 'Viewer upload accepted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.profiles set access_level='editor',is_active=false where id='819e09d2-5550-4456-9692-084548679a10';
set local role authenticated;
do $$
begin
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('equipment-reports','report-rls-rollback/inactive.pdf','819e09d2-5550-4456-9692-084548679a10');
    raise exception 'Inactive user upload accepted';
  exception when insufficient_privilege then null; end;
end $$;
rollback;

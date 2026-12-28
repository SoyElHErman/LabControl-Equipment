-- Qualify the outer Storage column: unqualified name bound to equipments.name.
alter policy reports_storage_insert on storage.objects
with check (
  bucket_id = 'equipment-reports'
  and (select private.current_access_level()) in ('admin', 'editor')
  and exists (
    select 1 from public.equipments e
    where e.id = (storage.foldername(objects.name))[1]
  )
);

-- Remove inherited default grants; RLS remains enabled as a second boundary.
revoke all on public.equipment_reports from anon,authenticated;
grant select,insert on public.equipment_reports to authenticated;

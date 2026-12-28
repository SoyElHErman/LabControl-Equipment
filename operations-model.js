/* Pure read model. Planning and evidence gaps never modify equipment or service plans. */
(function(root) {
  'use strict';
  const dayMs = 86400000;
  const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
  function day(value) {
    const text = String(value || '').slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const result = Date.parse(text + 'T00:00:00Z');
    return Number.isFinite(result) && new Date(result).toISOString().slice(0,10) === text ? result / dayMs : null;
  }
  const iso = (value) => new Date(value * dayMs).toISOString().slice(0,10);
  const maintenance = (type) => /mant|preventivo|proveedor/.test(normalize(type)) && normalize(type) !== 'no requiere mantenimiento';
  const calibration = (type) => /calibr/.test(normalize(type));
  function compute(input) {
    const today = day(input.today);
    if (today === null) throw new Error('Fecha de gestión no válida');
    const inventory = (input.equipments || []).filter((e) => normalize(e.status) !== 'fuera de servicio');
    const active = inventory.filter((e) => ['operativo','en mantenimiento'].includes(normalize(e.status)));
    const ids = new Set(active.map((e) => e.id));
    const byId = new Map(active.map((e) => [e.id,e]));
    const tasks = (input.tasks || []).filter((t) => ids.has(t.equipment.id) && day(t.due) !== null).map((t) => ({...t, days: day(t.due)-today}));
    const planned = (input.events || []).filter((e) => ids.has(e.equipmentId) && e.result === 'Planificado' && day(e.date) !== null && day(e.date) <= today+90)
      .map((event) => ({id:'event:'+event.id,event,equipment:byId.get(event.equipmentId),service:event.planType || event.type,due:event.date,days:day(event.date)-today,source:'planned'}));
    const matching = (task,row) => task.equipment.id === row.equipment.id && normalize(task.plan.type) === normalize(row.service);
    const covered = (task) => planned.some((row) => matching(task,row) && row.days >= 0 && day(row.due) <= day(task.due));
    const upcoming = tasks.filter((t) => t.days >= 0 && t.days <= 90);
    const unplanned = upcoming.filter((task) => !covered(task));
    const deadlines = tasks.filter((task) => task.days <= 90 && !planned.some((row) => matching(task,row))).map((task) => ({id:'deadline:'+task.id,equipment:task.equipment,service:task.plan.type,due:task.due,days:task.days,source:'deadline',task}));
    planned.forEach((row) => { row.lateSchedule = tasks.some((t) => matching(t,row) && day(row.due)>day(t.due)); });
    const queue = [...planned,...deadlines].sort((a,b) => a.days-b.days || Number(b.equipment.criticality==='Alta')-Number(a.equipment.criticality==='Alta') || a.id.localeCompare(b.id));
    const reportRows = (input.reports || []).filter((r) => ids.has(r.equipment_id));
    const evidence = input.reportsAvailable === false ? null : active.flatMap((equipment) => {
      const missing = (equipment.plans || []).flatMap((plan) => {
        if (day(plan.lastDone) === null) return [];
        const categories = [maintenance(plan.type) ? 'Mantenimiento' : '',calibration(plan.type) ? 'Calibración' : ''].filter(Boolean);
        return categories.filter((category) => !reportRows.some((r) => r.equipment_id === equipment.id && normalize(r.service_type).includes(normalize(category)) && day(r.report_date) !== null && day(r.report_date)>=day(plan.lastDone)))
          .map((category) => ({category,lastDone:plan.lastDone,service:plan.type}));
      });
      return missing.length ? [{equipment,missing}] : [];
    });
    const owners = active.filter((e) => !String(e.owner || '').trim());
    const noPlan = active.filter((e) => !(e.plans || []).some((p) => (maintenance(p.type) && day(p.nextDue) !== null) || normalize(p.type)==='no requiere mantenimiento'));
    const assessments = input.assessmentsAvailable === false ? null : active.flatMap((equipment) => {
      const missing = ['maintenance','verification','calibration','qualification'].filter((kind) => !(input.assessments || []).some((r) => r.equipment_id===equipment.id && r.kind===kind && r.status==='approved'));
      return missing.length ? [{equipment,missing}] : [];
    });
    const weeks = Array.from({length:13},(_,index) => {
      const start = today+index*7; const end = start+6;
      return {index,start:iso(start),end:iso(end),planned:planned.filter((r) => day(r.due)>=start && day(r.due)<=end),unplanned:unplanned.filter((t) => day(t.due)>=start && day(t.due)<=end)};
    });
    const overdue = tasks.filter((t) => t.days<0);
    const week = queue.filter((r) => r.days>=0 && r.days<7);
    const maintenanceOpen = active.filter((e) => normalize(e.status)==='en mantenimiento');
    return {inventory,active,tasks,planned,queue,upcoming,unplanned,overdue,week,evidence,owners,noPlan,assessments,weeks,maintenanceOpen,
      coordinated:upcoming.length ? Math.round((upcoming.length-unplanned.length)*100/upcoming.length) : null,
      overdueEquipment:[...new Set(overdue.map((t)=>t.equipment.id))].map((id)=>byId.get(id)),
      overdueCritical:[...new Set(overdue.filter((t)=>t.equipment.criticality==='Alta').map((t)=>t.equipment.id))].map((id)=>byId.get(id))};
  }
  const api = {compute,day};
  if (typeof module !== 'undefined' && module.exports) module.exports=api;
  else root.LabOperations=api;
})(typeof window !== 'undefined' ? window : globalThis);

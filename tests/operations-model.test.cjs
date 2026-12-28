const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compute, day } = require('../operations-model.js');
const equipment = { id:'a', status:'Operativo', owner:'Responsable', criticality:'Alta', plans:[{type:'Calibración/Mantención',lastDone:'2026-01-01',nextDue:'2027-01-10'}] };
const task = (due) => ({id:'a-plan',equipment,plan:equipment.plans[0],due});
const base = { today:'2026-12-28',equipments:[equipment],tasks:[task('2027-01-10')] };

test('Empty and unavailable data remain distinct; strict dates reject invalid days',()=>{
  const empty=compute({today:base.today});
  assert.equal(empty.active.length,0); assert.equal(empty.coordinated,null); assert.equal(empty.weeks.length,13);
  assert.equal(day('2026-02-30'),null); assert.throws(()=>compute({today:'invalid'}));
  const unknown=compute({...base,reportsAvailable:false,assessmentsAvailable:false});
  assert.equal(unknown.evidence,null); assert.equal(unknown.assessments,null);
});
test('Only operational and maintenance equipment enter the operational model',()=>{
  const retired={...equipment,id:'r',status:'Fuera de servicio'};
  const observed={...equipment,id:'o',status:'Observación'};
  const data=compute({...base,equipments:[equipment,retired,observed],tasks:[task('2026-12-01'),{...task('2026-12-01'),equipment:retired}],events:[{id:'r',equipmentId:'r',date:'2026-12-29',result:'Planificado',type:'Calibración/Mantención'}]});
  assert.equal(data.inventory.length,2); assert.equal(data.active.length,1); assert.equal(data.overdue.length,1); assert.equal(data.overdueCritical.length,1); assert.equal(data.planned.length,0);
});
test('A coordinated service replaces its deadline in the action queue, even when late',()=>{
  const event={id:'e',equipmentId:'a',date:'2027-01-09',result:'Planificado',type:'Calibración/Mantención'};
  const coordinated=compute({...base,events:[event]});
  assert.equal(coordinated.queue.length,1); assert.equal(coordinated.coordinated,100); assert.equal(coordinated.unplanned.length,0);
  const late=compute({...base,events:[{...event,date:'2027-01-12'}]});
  assert.equal(late.queue.length,1); assert.equal(late.queue[0].lateSchedule,true); assert.equal(late.coordinated,0); assert.equal(late.unplanned.length,1);
  const historical=compute({...base,events:[{...event,result:'Conforme'}]});
  assert.equal(historical.planned.length,0); assert.equal(historical.queue[0].source,'deadline');
});
test('Evidence requires matching equipment, discipline and a recent report',()=>{
  const report={equipment_id:'a',service_type:'Mantenimiento',report_date:'2026-01-01'};
  const partial=compute({...base,reports:[report]});
  assert.deepEqual(partial.evidence[0].missing.map(m=>m.category),['Calibración']);
  assert.equal(compute({...base,reports:[{...report,service_type:'Mantenimiento y calibración'}]}).evidence.length,0);
  assert.equal(compute({...base,reports:[{...report,report_date:'2025-12-31'}]}).evidence[0].missing.length,2);
});
test('Approved disciplines, exemptions and the 90-day horizon are respected',()=>{
  const data=compute({...base,assessments:['maintenance','calibration','verification','qualification'].map(kind=>({equipment_id:'a',kind,status:'approved'}))});
  assert.equal(data.assessments.length,0); assert.equal(data.noPlan.length,0);
  assert.equal(data.weeks.reduce((n,w)=>n+w.unplanned.length,0),1);
  const exempt={...equipment,plans:[{type:'No requiere mantenimiento'}]};
  const result=compute({...base,equipments:[exempt],tasks:[]});
  assert.equal(result.noPlan.length,0); assert.equal(result.evidence.length,0);
  assert.equal(compute({...base,equipments:[{...equipment,plans:[{type:'Mantenimiento',nextDue:''}]}]}).noPlan.length,1);
});

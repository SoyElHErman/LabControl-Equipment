/* Presentation uses the current filtered Supabase state; no independent data requests. */
function commandCenterModel(context = dashboardContext()) {
  const ids = new Set(context.activeEquipments.map((e) => e.id));
  return LabOperations.compute({
    today: dateInputValue(), equipments: context.equipments, tasks: context.tasks,
    events: state.events.filter((e) => ids.has(e.equipmentId) && (context.filters.provider === 'Todos' || e.provider === context.filters.provider)),
    reports: state.equipmentReports || [], reportsAvailable: !state.reportsError,
    assessments: state.riskAssessments || [], assessmentsAvailable: !state.riskError
  });
}

function commandButton(label, command, extra = '', tone = 'secondary') {
  return '<button type="button" class="action-button compact ' + tone + '" data-command="' + command + '" ' + extra + '>' + escapeHtml(label) + icon('arrow') + '</button>';
}

function renderCommandPriorities(model) {
  const cards = [
    {key:'overdue', label:'Vencimientos atrasados', value:model.overdue.length, tone:model.overdue.length ? 'danger':'neutral', icon:'alert', text:model.overdueEquipment.length + ' equipos · ' + model.overdueCritical.length + ' críticos'},
    {key:'week', label:'Próximos 7 días', value:model.week.length, tone:model.week.length ? 'warning':'neutral', icon:'calendar', text:'Tareas programadas y vencimientos'},
    {key:'maintenance', label:'Intervenciones abiertas', value:model.maintenanceOpen.length, tone:model.maintenanceOpen.length ? 'info':'neutral', icon:'wrench', text:'Equipos en mantenimiento'},
    {key:'evidence', label:'Evidencia pendiente', value:model.evidence?.length ?? '—', tone:model.evidence?.length ? 'warning':'neutral', icon:'file', text:model.evidence === null ? 'Reportes no disponibles' : 'Equipos con ejecuciones sin reporte'}
  ];
  return '<div class="command-priorities">' + cards.map((c) => '<button class="command-priority ' + c.tone + '" type="button" data-command="list" data-list="' + c.key + '" ' + (c.key==='evidence' && model.evidence===null ? 'disabled' : '') + '><span class="priority-heading"><span class="priority-icon">' + icon(c.icon) + '</span><span>' + escapeHtml(c.label) + '</span>' + icon('arrow') + '</span><strong>' + escapeHtml(c.value) + '</strong><small>' + escapeHtml(c.text) + '</small></button>').join('') + '</div>';
}

function commandGauge(value, label) {
  const count = 48;
  const filled = value === null ? 0 : Math.round(count*value/100);
  const ticks = Array.from({length:count},(_,i) => {
    const angle=Math.PI*(1-i/(count-1));
    const x=(radius)=>100+Math.cos(angle)*radius;
    const y=(radius)=>102-Math.sin(angle)*radius;
    return '<line x1="'+x(70).toFixed(2)+'" y1="'+y(70).toFixed(2)+'" x2="'+x(88).toFixed(2)+'" y2="'+y(88).toFixed(2)+'" class="'+(i<filled?'gauge-filled':'gauge-track')+'" />';
  }).join('');
  return '<div class="command-gauge"><svg viewBox="0 0 200 115" role="img" aria-label="'+escapeHtml(label)+'">'+ticks+'</svg><div><strong>'+(value===null?'—':value+'<small>%</small>')+'</strong><span>Autorizados para operar</span></div></div>';
}

function renderCommandReadiness(context, metrics) {
  const ready = metrics.total ? Math.round(metrics.authorized*100/metrics.total) : null;
  const rows = [
    ['Autorizados',metrics.authorized,'success','authorized'],
    ['Operativos por regularizar',Math.max(0,metrics.available-metrics.authorized),'danger','operativeUnauthorized'],
    ['En mantenimiento',metrics.maintenance,'info','maintenance']
  ];
  const segment = rows.map(([label,value,tone]) => '<span class="'+tone+'" style="width:'+(metrics.total?value*100/metrics.total:0)+'%" title="'+escapeHtml(label)+': '+value+'"></span>').join('');
  return '<article class="command-readiness"><div class="command-widget-head"><h3>Capacidad disponible</h3><span>'+formatNumber(metrics.total)+' activos</span></div>'
    +commandGauge(ready,metrics.authorized+' de '+metrics.total+' equipos activos autorizados')+'<div class="command-segments" aria-hidden="true">'+segment+'</div><div class="readiness-legend">'
    +rows.map(([label,value,tone,key])=>'<button type="button" data-action="open-kpi-details" data-kpi-id="'+key+'"><span class="legend-dot '+tone+'"></span><span>'+label+'</span><strong>'+value+'</strong>'+icon('arrow')+'</button>').join('')
    +'</div><div class="readiness-bottom"><span>Objetivo de autorización</span><strong>100%</strong></div><button type="button" class="command-annual" data-action="open-kpi-details" data-kpi-id="annualMaintenance"><span>Mantención '+metrics.annualMaintenance.year+'<small>'+metrics.annualMaintenance.completed+' de '+metrics.annualMaintenance.planned+' ciclos aplicables</small></span><strong>'+percentOrInfo(metrics.annualMaintenance.percent)+'</strong>'+icon('arrow')+'</button></article>';
}

function renderCommandPlanning(model) {
  const max=Math.max(...model.weeks.map(w=>w.planned.length+w.unplanned.length),1);
  const bars=model.weeks.map((w,i)=>'<button type="button" class="command-week" data-command="week" data-week="'+i+'" aria-label="'+escapeHtml(formatDate(w.start)+' al '+formatDate(w.end)+': '+w.planned.length+' programadas, '+w.unplanned.length+' vencimientos sin coordinación en plazo')+'" title="'+escapeHtml(formatDate(w.start)+' · '+w.planned.length+' programadas / '+w.unplanned.length+' por coordinar')+'"><span class="week-total">'+(w.planned.length+w.unplanned.length||'')+'</span><span class="week-column"><span class="week-unplanned" style="height:'+(w.unplanned.length/max*100)+'%"></span><span class="week-planned" style="height:'+(w.planned.length/max*100)+'%"></span></span><span class="week-date">'+(i%2===0?escapeHtml(new Intl.DateTimeFormat('es-CL',{day:'2-digit',month:'short'}).format(parseLocalDate(w.start))):'')+'</span></button>').join('');
  return '<article class="command-planning"><div class="command-widget-head"><div><h3>Horizonte de servicio</h3><p>'+formatDate(model.weeks[0].start)+' — '+formatDate(model.weeks.at(-1).end)+'</p></div>'+commandButton('Agenda','calendar')+'</div>'
    +'<div class="planning-totals"><div><strong>'+model.upcoming.length+'</strong><span>Vencimientos a 90 días</span></div><div><strong>'+model.unplanned.length+'</strong><span>Sin fecha coordinada en plazo</span></div><div><strong>'+(model.coordinated===null?'—':model.coordinated+'%')+'</strong><span>Coordinación en plazo</span></div></div>'
    +'<div class="command-week-chart">'+bars+'</div><div class="command-chart-legend"><span><i class="legend-dot info"></i>Tareas programadas</span><span><i class="legend-dot neutral"></i>Vencimientos por coordinar</span></div>'
    +'<div class="planning-footer"><span>'+model.planned.filter(r=>r.lateSchedule).length+' tareas con fecha posterior al vencimiento</span>'+commandButton('Revisar coordinación','list','data-list="unplanned"')+'</div></article>';
}

function renderCommandQueueRow(row) {
  const late = row.days<0 || row.lateSchedule;
  const dateText = row.days<0 ? Math.abs(row.days)+' d de atraso' : row.days===0?'Hoy':formatDate(row.due);
  const source = row.source==='planned' ? row.lateSchedule?'Programada fuera de plazo':'Programada' : 'Por coordinar';
  const main = '<button class="command-equipment" type="button" data-action="select-equipment" data-id="'+escapeHtml(row.equipment.id)+'">'+equipmentPhotoMarkup(row.equipment,'command-equipment-photo')+'<span><strong>'+escapeHtml(row.equipment.name)+'</strong><small>'+escapeHtml(row.equipment.assetTag)+' · '+escapeHtml(row.service)+'</small></span></button>';
  const action = canEditData() ? '<button type="button" class="icon-button secondary" title="'+(row.event?'Editar tarea':'Planificar servicio')+'" data-action="'+(row.event?'edit-event':'add-event')+'" data-id="'+escapeHtml(row.event?.id || row.equipment.id)+'" data-type="'+escapeHtml(row.service)+'">'+icon(row.event?'edit':'plus')+'</button>' : '';
  return '<div class="command-queue-row">'+main+'<span class="command-queue-owner">'+escapeHtml(row.equipment.owner || 'Sin responsable')+'</span><span class="command-queue-date '+(late?'danger':'')+'">'+escapeHtml(dateText)+'<small>'+source+'</small></span>'+action+'</div>';
}

function renderCommandQueue(model) {
  const queue = model.queue.filter(r=>r.days<=30).slice(0,8);
  return '<div class="command-queue"><div class="command-widget-head"><div><h3>Cola de trabajo</h3><p>Atrasos y próximos 30 días</p></div>'+commandButton('Ver todo','list','data-list="queue"')+'</div>'
    +(queue.length?queue.map(renderCommandQueueRow).join(''):emptyState('No hay tareas ni vencimientos pendientes en los próximos 30 días.'))+'</div>';
}

function renderCommandQuality(model) {
  const gaps = [
    ['owners','Sin responsable',model.owners.length,'users'],
    ['plans','Plan preventivo incompleto',model.noPlan.length,'wrench'],
    ['assessments','Evaluación incompleta',model.assessments?.length ?? null,'shield'],
    ['evidence','Ejecuciones sin reporte',model.evidence?.length ?? null,'file']
  ];
  return '<div class="command-quality"><div class="command-widget-head"><div><h3>Brechas de gestión</h3><p>Equipos activos que requieren completar información</p></div></div>'
    +gaps.map(([key,label,count,glyph])=>'<button type="button" data-command="list" data-list="'+key+'" '+(count===null?'disabled':'')+'><span class="quality-symbol">'+icon(glyph)+'</span><span>'+label+'</span><strong class="'+(count?'warning':'')+'">'+(count===null?'—':count)+'</strong>'+icon('arrow')+'</button>').join('')+'</div>';
}

function renderCommandCosts(context,metrics) {
  const valued=context.activeEvents.filter(e=>Number(e.cost)>0);
  const missing=context.activeEvents.filter(e=>Number(e.cost)<=0 && (isMaintenanceService(e.planType||e.type)||isCalibrationService(e.planType||e.type)));
  const usage=metrics.periodBudget ? Math.round(metrics.cost*100/metrics.periodBudget) : null;
  const byEquipment=Object.entries(groupBy(valued,e=>e.equipmentId)).map(([id,events])=>({equipment:getEquipment(id),cost:events.reduce((s,e)=>s+Number(e.cost||0),0)})).sort((a,b)=>b.cost-a.cost).slice(0,3);
  return '<div class="command-costs"><div class="command-widget-head"><div><h3>Control económico</h3><p>'+escapeHtml(context.range.label)+'</p></div>'+commandButton('Costos','costs')+'</div><div class="command-cost-total"><span>Costo real registrado</span><strong>'+(valued.length?formatMoney(metrics.cost):'Sin monto registrado')+'</strong><span>'+valued.length+' eventos valorizados · '+missing.length+' servicios sin costo informado</span></div>'
    +'<div class="command-budget"><div><span>Presupuesto del periodo</span><strong>'+(metrics.periodBudget?formatMoney(metrics.periodBudget):'No definido')+'</strong></div><progress aria-label="Uso del presupuesto del periodo" max="100" value="'+Math.min(usage||0,100)+'"></progress><small>'+(usage===null?'Sin base para comparar':usage+'% utilizado'+(usage>100?' · Sobre presupuesto':''))+'</small></div>'
    +'<div class="command-cost-ranking">'+(byEquipment.length?byEquipment.map(row=>'<button type="button" data-action="select-equipment" data-id="'+escapeHtml(row.equipment.id)+'"><span>'+escapeHtml(row.equipment.assetTag)+' · '+escapeHtml(row.equipment.name)+'</span><strong>'+formatMoney(row.cost)+'</strong></button>').join(''):emptyState('Sin costos valorizados para los filtros seleccionados.'))+'</div></div>';
}

function renderOperationsDashboard(context,metrics,lastUpdated,filterOptions) {
  const model=commandCenterModel(context);
  return '<div class="dashboard-executive command-center">'+renderDashboardHeader(context,lastUpdated)
    +(state.ui.dashboardFiltersVisible?renderDashboardFilters(context,filterOptions):'')
    +dashboardSection('kpis','Pulso del laboratorio','', 'layout','<div class="kpi-grid executive-kpis command-primary-kpis">'+renderDashboardKpis(metrics,'primary')+'</div>','kpi-section')
    +dashboardSection('priorities','Prioridades de gestión','', 'alert',renderCommandPriorities(model))
    +dashboardSection('operations','Disponibilidad y coordinación','', 'calendar','<div class="command-top-grid">'+renderCommandReadiness(context,metrics)+renderCommandPlanning(model)+'</div>')
    +dashboardSection('execution','Ejecución y control','', 'layout','<div class="command-work-grid">'+renderCommandQueue(model)+renderCommandQuality(model)+'</div>')
    +dashboardSection('economics','Recursos y cumplimiento','', 'wallet','<div class="command-bottom-grid">'+renderCommandCosts(context,metrics)+'<div class="command-area">'+renderComplianceByArea(context,isMaintenanceService,'Vigencia preventiva por área')+renderComplianceByArea(context,isCalibrationService,'Vigencia de calibración por área')+'</div></div>')
    +dashboardSection('inventoryValue','Valor del inventario en gestión','Fuera de servicio excluidos de todos los cálculos.','wallet',renderInventoryValueSummary(context.equipments))
    +dashboardSection('riskEvaluations','Evaluación de frecuencias de la flota activa','','shield',renderRiskOverview(context.activeEquipments))
    +'<div class="command-footer"><span>Actualizado '+escapeHtml(lastUpdated)+'</span><span>'+formatNumber(context.equipments.length)+' equipos filtrados · '+formatNumber(context.activeEquipments.length)+' activos</span></div></div>';
}

function openCommandList(kind,weekIndex) {
  const context=dashboardContext(); const model=commandCenterModel(context);
  let title='Cola de trabajo'; let rows=[]; let taskRows=null;
  const equipmentRows=(items,description)=>items.map(equipment=>({equipment,detail:description}));
  if(kind==='overdue') {title='Vencimientos atrasados'; taskRows=model.overdue.map(t=>({equipment:t.equipment,service:t.plan.type,due:t.due,days:t.days,source:'deadline'}));}
  else if(kind==='week') {title='Próximos 7 días';taskRows=model.week;}
  else if(kind==='queue') taskRows=model.queue;
  else if(kind==='maintenance') {title='Intervenciones abiertas';rows=equipmentRows(model.maintenanceOpen,'Estado: En mantenimiento');}
  else if(kind==='unplanned') {title='Vencimientos sin coordinación en plazo';taskRows=model.unplanned.map(t=>({equipment:t.equipment,service:t.plan.type,due:t.due,days:t.days,source:'deadline'}));}
  else if(kind==='owners') {title='Equipos sin responsable';rows=equipmentRows(model.owners,'Responsable no asignado');}
  else if(kind==='plans') {title='Plan preventivo incompleto';rows=equipmentRows(model.noPlan,'Sin plan preventivo con vencimiento válido ni exención documentada');}
  else if(kind==='assessments') {title='Evaluaciones por completar';rows=(model.assessments||[]).map(r=>({...r,detail:r.missing.map(k=>Risk.kinds[k].label).join(' · ')}));}
  else if(kind==='evidence') {title='Ejecuciones sin reporte adjunto';rows=(model.evidence||[]).map(r=>({...r,detail:r.missing.map(m=>m.category+' · '+formatDate(m.lastDone)).join(' / ')}));}
  else if(kind==='planningWeek') {const w=model.weeks[Number(weekIndex)];if(!w)return;title='Trabajo del '+formatDate(w.start)+' al '+formatDate(w.end);taskRows=model.queue.filter(r=>r.due>=w.start && r.due<=w.end);}
  else return;
  const content=taskRows?taskRows.map(renderCommandQueueRow).join(''):rows.map(row=>'<div class="command-detail-row"><button type="button" class="command-equipment" data-action="select-equipment" data-id="'+escapeHtml(row.equipment.id)+'">'+equipmentPhotoMarkup(row.equipment,'command-equipment-photo')+'<span><strong>'+escapeHtml(row.equipment.assetTag)+' · '+escapeHtml(row.equipment.name)+'</strong><small>'+escapeHtml(row.detail)+'</small></span></button>'
    +(kind==='evidence' && canEditData()?'<button class="action-button compact secondary" type="button" data-action="attach-equipment-report" data-id="'+escapeHtml(row.equipment.id)+'">'+icon('plus')+' Adjuntar</button>':kind==='assessments'?'<button class="action-button compact secondary" type="button" data-command="assess" data-id="'+escapeHtml(row.equipment.id)+'" data-kind="'+row.missing[0]+'">Evaluar</button>':'')+'</div>').join('');
  openModal('<div class="modal management-modal command-modal" role="dialog" aria-modal="true" aria-label="'+escapeHtml(title)+'"><div class="modal-header"><div><h2>'+escapeHtml(title)+'</h2><p>'+(taskRows?taskRows.length:rows.length)+' registros · Filtros del dashboard aplicados</p></div>'+modalWindowControls()+'</div><div class="modal-body">'+(content||emptyState('No hay registros pendientes en esta selección.'))+'</div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="close-modal">Cerrar</button></div></div>');
}

document.addEventListener('click',event=>{
  const button=event.target.closest('[data-command]');if(!button)return;
  const action=button.dataset.command;
  if(action==='mode') {state.ui.dashboardMode=button.dataset.mode==='analytics'?'analytics':'operations';saveState();renderDashboard();}
  if(action==='list') openCommandList(button.dataset.list);
  if(action==='week') openCommandList('planningWeek',button.dataset.week);
  if(action==='calendar') setActiveView('calendario');
  if(action==='costs') setActiveView('costos');
  if(action==='assess') openRiskAssessment(button.dataset.id,button.dataset.kind);
});

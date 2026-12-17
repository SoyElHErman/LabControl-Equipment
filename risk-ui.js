/* Uses the existing application session, modal, permissions and Supabase client. */
const Risk = window.LabRisk;
const riskUi = { search: '', status: 'all', area: 'all', kind: 'maintenance', page: 1 };
let riskSaveBusy = false;
let indexedRiskRows;
let riskIndex = new Map();

async function loadRiskRows() {
  try {
    const rows = [];
    for (let start = 0; ; start += 1000) {
      const response = await supabaseClient.from('equipment_risk_assessments').select('*')
        .order('created_at', { ascending: false }).order('id').range(start, start + 999);
      const batch = requireSupabaseResponse(response);
      rows.push(...batch);
      if (batch.length < 1000) break;
    }
    return { rows, error: '' };
  } catch (error) {
    console.warn('Evaluaciones no disponibles:', error.message);
    return { rows: [], error: 'No se pudieron cargar las evaluaciones. Reintenta; si persiste, revisa la migración de Supabase.' };
  }
}

function latestRisk(equipmentId, kind) {
  const rows = state.riskAssessments || [];
  if (rows !== indexedRiskRows) {
    indexedRiskRows = rows;
    riskIndex = new Map();
    rows.forEach((item) => {
      const key = JSON.stringify([item.equipment_id, item.kind]);
      if (!riskIndex.has(key)) riskIndex.set(key, item);
    });
  }
  return riskIndex.get(JSON.stringify([equipmentId, kind]));
}

function riskPlan(equipment, kind, assessment) {
  if (assessment?.plan_type) return equipment.plans.find((plan) => plan.type === assessment.plan_type);
  return equipment.plans.find((plan) => kind === 'maintenance'
    ? isMaintenanceService(plan.type) || isMaintenanceExemptionService(plan.type)
    : kind === 'verification' ? /verifica/i.test(plan.type) : kind === 'calibration' ? /calibr/i.test(plan.type) : plan.type === Risk.kinds[kind].service);
}

function riskComparison(equipment, kind, assessment) {
  if (!assessment) return { label: 'Sin evaluar', tone: 'neutral', status: 'pending' };
  const result = Risk.calculate(kind, assessment.input);
  if (!result.complete || !result.approvable) return { label: 'Falta evidencia', tone: 'warning', status: 'incomplete' };
  const plan = riskPlan(equipment, kind, assessment);
  const decision = assessment.status === 'approved' ? assessment.decision : null;
  const value = decision?.value ?? result.value;
  const unit = decision?.unit || result.unit;
  const none = (decision?.mode || result.mode) === 'none';
  const same = none ? kind === 'maintenance' ? hasMaintenanceExemption(equipment) : !plan
    : plan && !isMaintenanceExemptionService(plan.type) && (unit === 'days' ? Number(plan.frequencyDays) === value : !plan.frequencyDays && plan.frequencyMonths === value);
  const overdue = assessment.review_due && daysUntil(assessment.review_due) < 0;
  if (overdue) return { label: 'Revisión vencida', tone: 'warning', status: 'review' };
  if (assessment.status !== 'approved') return { label: same ? 'Coincide · por aprobar' : 'Diferencia · por aprobar', tone: same ? 'info' : 'warning', status: same ? 'submitted' : 'difference' };
  return { label: same ? 'Aprobada · alineada' : 'Aprobada · difiere del plan', tone: same ? 'success' : 'warning', status: same ? 'aligned' : 'difference' };
}

function riskStats(equipments) {
  const pairs = equipments.flatMap((eq) => Object.keys(Risk.kinds).map((kind) => riskComparison(eq, kind, latestRisk(eq.id, kind))));
  return { total: pairs.length, pending: pairs.filter((item) => item.status === 'pending').length,
    aligned: pairs.filter((item) => item.status === 'aligned').length, differences: pairs.filter((item) => item.status === 'difference').length };
}

function renderRiskOverview(equipments = state.equipments) {
  if (state.riskError) return '<div class="risk-notice" role="alert">Evaluaciones: sin información disponible. <button class="action-button compact secondary" type="button" data-action="open-risk-view">Ver estado / reintentar</button></div>';
  const stats = riskStats(equipments);
  const assessed = stats.total - stats.pending;
  return '<div class="risk-coverage"><div><span class="eyebrow">Control de frecuencias</span><h3>' + assessed + ' de ' + stats.total + ' evaluaciones registradas</h3>'
    + '<p>' + stats.pending + ' pendientes · ' + stats.differences + ' diferencias · ' + stats.aligned + ' aprobadas y alineadas</p></div>'
    + '<progress aria-label="Cobertura de evaluación" value="' + assessed + '" max="' + (stats.total || 1) + '"></progress>'
    + '<button class="action-button secondary" data-action="open-risk-view" type="button">' + icon('shield') + ' Evaluaciones</button></div>';
}

function renderRiskFicha(equipment) {
  if (state.riskError) return '<section class="risk-ficha"><h2>Evaluación de frecuencias</h2><div class="risk-notice">' + escapeHtml(state.riskError) + '</div></section>';
  return '<section class="risk-ficha"><div class="section-title"><h2>' + icon('shield') + ' Evaluación de frecuencias</h2></div><div class="risk-ficha-grid">'
    + Object.entries(Risk.kinds).map(([kind, config]) => {
      const assessment = latestRisk(equipment.id, kind);
      const comparison = riskComparison(equipment, kind, assessment);
      const result = assessment && Risk.calculate(kind, assessment.input);
      const decision = assessment?.decision;
      const approved = assessment?.status === 'approved';
      return '<div class="risk-ficha-item"><strong>' + config.label + '</strong><span class="badge ' + comparison.tone + '">' + comparison.label + '</span><p>'
        + (result?.complete ? escapeHtml(approved && decision ? decision.mode === 'none' ? 'No aplica' : Risk.intervalLabel(decision.value, decision.unit) : result.label) + ' · ' + result.score + '/100' : 'Sin información suficiente')
        + '</p><button class="action-button compact secondary" type="button" data-action="assess-equipment" data-id="' + escapeHtml(equipment.id) + '" data-kind="' + kind + '">' + icon(canEditData() ? 'edit' : 'eye') + (assessment ? ' Ver evaluación' : canEditData() ? ' Evaluar' : ' Sin evaluar') + '</button></div>';
    }).join('') + '</div></section>';
}

function riskFilteredEquipments() {
  return state.equipments.filter((eq) => (!riskUi.search || [eq.assetTag, eq.name, eq.type, eq.serial, eq.owner].join(' ').toLocaleLowerCase('es').includes(riskUi.search.toLocaleLowerCase('es')))
    && (riskUi.area === 'all' || eq.location === riskUi.area)
    && (riskUi.status === 'all' || riskComparison(eq, riskUi.kind, latestRisk(eq.id, riskUi.kind)).status === riskUi.status));
}

function renderRiskRows() {
  const rows = riskFilteredEquipments();
  const pages = Math.max(1, Math.ceil(rows.length / 30));
  riskUi.page = Math.max(1, Math.min(riskUi.page, pages));
  const html = rows.slice((riskUi.page - 1) * 30, riskUi.page * 30).map((eq) => {
    return '<tr><td><button type="button" class="risk-equipment-link" data-action="select-equipment" data-id="' + escapeHtml(eq.id) + '">' + escapeHtml(eq.assetTag) + '</button><strong class="risk-equipment-name">' + escapeHtml(eq.name) + '</strong><small>' + escapeHtml(eq.location || 'Sin área') + ' · ' + escapeHtml(eq.status) + '</small></td>'
      + Object.keys(Risk.kinds).map((kind) => {
        const assessment = latestRisk(eq.id, kind);
        const result = assessment && Risk.calculate(kind, assessment.input);
        const comparison = riskComparison(eq, kind, assessment);
        const plan = riskPlan(eq, kind, assessment);
        const current = plan ? isMaintenanceExemptionService(plan.type) ? 'No requiere' : planFrequencyLabel(plan) : 'Sin plan';
        return '<td><span class="risk-current">Vigente: ' + escapeHtml(current) + '</span><button type="button" class="risk-cell-button" data-action="assess-equipment" data-id="' + escapeHtml(eq.id) + '" data-kind="' + kind + '"><span class="badge ' + comparison.tone + '">' + comparison.label + '</span><span>'
          + (result?.complete ? result.score + '/100 · ' + escapeHtml(result.label) : canEditData() ? '+ Evaluar' : 'Sin evaluación') + '</span></button></td>';
      }).join('') + '</tr>';
  }).join('');
  $('#riskTableBody').innerHTML = html || '<tr><td colspan="5">' + emptyState('No hay equipos para los filtros seleccionados.') + '</td></tr>';
  $('#riskPagination').innerHTML = '<span>' + rows.length + ' equipos · Página ' + riskUi.page + ' de ' + pages + '</span><div class="table-actions"><button class="icon-button secondary" title="Página anterior" data-action="risk-page" data-step="-1" ' + (riskUi.page === 1 ? 'disabled' : '') + '>' + icon('minus') + '</button><button class="icon-button secondary" title="Página siguiente" data-action="risk-page" data-step="1" ' + (riskUi.page === pages ? 'disabled' : '') + '>' + icon('plus') + '</button></div>';
}

function renderEvaluaciones() {
  $('#evaluacionesView').innerHTML = '<div class="risk-page"><div class="risk-heading"><div><span class="eyebrow">ISO/IEC 17025 · Gestión basada en riesgo</span><h2>Frecuencias con fundamento</h2><p>Evaluación independiente de mantenimiento, verificación, calibración y calificación.</p></div><div class="table-actions"><button class="action-button secondary" type="button" data-action="risk-method">' + icon('book') + ' Metodología</button><button class="action-button secondary" type="button" data-action="risk-export">' + icon('download') + ' Exportar CSV</button></div></div>'
    + (state.riskError ? '<div class="risk-notice" role="alert">' + escapeHtml(state.riskError) + ' <button type="button" class="action-button compact secondary" data-action="risk-reload">Reintentar</button></div>' : '')
    + renderRiskOverview()
    + '<div class="risk-tabs" role="group" aria-label="Disciplina para filtro">' + Object.entries(Risk.kinds).map(([kind, config]) => '<button type="button" data-action="risk-kind" data-kind="' + kind + '" aria-pressed="' + (kind === riskUi.kind) + '" class="' + (kind === riskUi.kind ? 'active' : '') + '">' + config.label + '</button>').join('') + '</div>'
    + '<div class="toolbar risk-toolbar"><div class="control"><label for="riskSearch">Buscar equipo</label><input id="riskSearch" type="search" value="' + escapeHtml(riskUi.search) + '" placeholder="Código, nombre o serie" /></div><div class="control"><label for="riskArea">Área</label><select id="riskArea"><option value="all">Todas</option>' + [...new Set(state.equipments.map((eq) => eq.location).filter(Boolean))].sort().map((area) => '<option ' + (riskUi.area === area ? 'selected' : '') + ' value="' + escapeHtml(area) + '">' + escapeHtml(area) + '</option>').join('') + '</select></div><div class="control"><label for="riskStatus">Estado de evaluación</label><select id="riskStatus">' + [['all','Todos'],['pending','Sin evaluar'],['incomplete','Falta evidencia'],['submitted','Por aprobar'],['difference','Diferencias con el plan'],['aligned','Aprobada y alineada'],['review','Revisión vencida']].map(([value,label]) => '<option value="' + value + '" ' + (value === riskUi.status ? 'selected' : '') + '>' + label + '</option>').join('') + '</select></div></div>'
    + '<div class="table-wrap"><table class="risk-table"><thead><tr><th>Equipo / área</th>' + Object.values(Risk.kinds).map((kind) => '<th>' + kind.label + '</th>').join('') + '</tr></thead><tbody id="riskTableBody"></tbody></table></div><div id="riskPagination" class="risk-pagination"></div></div>';
  renderRiskRows();
}

function riskSelect(label, name, options, value, required = true) {
  return '<div class="control"><label for="risk-' + name + '">' + label + '</label><select id="risk-' + name + '" name="' + name + '" ' + (required ? 'required' : '') + '><option value="">Seleccionar</option>' + options.map(([key, text]) => '<option value="' + escapeHtml(key) + '" ' + (String(value) === String(key) ? 'selected' : '') + '>' + escapeHtml(text) + '</option>').join('') + '</select></div>';
}

function readRiskInput(form) {
  const data = Object.fromEntries(new FormData(form));
  return { answers: Object.fromEntries(Risk.questions.filter((q) => data[q.id] !== '').map((q) => [q.id, Number(data[q.id])])), applicable: data.applicable, requirement: data.requirement,
    maxInterval: data.maxInterval || '', requirementRef: data.requirementRef || '', evidence: data.evidence || '', historyRef: data.historyRef || '', exemptionEvidence: data.exemptionEvidence || '' };
}

function riskResultHtml(kind, input) {
  const result = Risk.calculate(kind, input);
  if (!result.complete) return '<span class="eyebrow">Resultado preliminar</span><h3>Sin información suficiente</h3><p>' + (Risk.questions.length - result.missing.length) + ' de ' + Risk.questions.length + ' criterios respondidos.</p>';
  return '<span class="eyebrow">Recomendación · ' + Risk.version + '</span><div class="risk-score"><strong>' + result.score + '<small>/100</small></strong><span class="badge ' + ['success','info','warning','danger'][result.band] + '">' + result.risk + '</span></div><h3>' + escapeHtml(result.label) + '</h3><progress aria-label="Puntuación de riesgo" value="' + result.score + '" max="100"></progress>'
    + '<ul>' + [...result.reasons, ...result.blockers].map((reason) => '<li>' + escapeHtml(reason) + '</li>').join('') + '</ul>'
    + '<details><summary>Desglose de la puntuación</summary><table class="risk-score-table"><thead><tr><th>Criterio</th><th>Nivel</th><th>Peso</th><th>Puntos</th></tr></thead><tbody>' + result.contributions.map((part) => '<tr><td>' + escapeHtml(Risk.questions.find((q) => q.id === part.id).label) + '</td><td>' + part.value + '</td><td>' + part.weight + '</td><td>' + part.points + '</td></tr>').join('') + '</tbody></table><p>100 × Σ((nivel − 1) × peso) / Σ(4 × peso). Umbrales: 25, 50 y 75. Intervalos propuestos internos, sujetos a límites documentados.</p></details>';
}

function riskHistoryRow(item, editable) {
  const decision = item.decision;
  const approval = item.approved_by ? state.users.find((user) => user.id === item.approved_by)?.name || 'Usuario registrado' : '';
  return '<div class="risk-history-row"><div><strong>' + (item.status === 'approved' ? 'Aprobada' : 'Evaluación registrada') + '</strong>'
    + '<span>' + escapeHtml(new Date(item.created_at).toLocaleString('es-CL')) + ' · ' + escapeHtml(state.users.find((user) => user.id === item.created_by)?.name || 'Usuario registrado') + '</span>'
    + (approval ? '<span>Aprobó: ' + escapeHtml(approval) + ' · ' + escapeHtml(new Date(item.approved_at).toLocaleString('es-CL')) + '</span>' : '') + '</div>'
    + '<p>' + escapeHtml(decision ? (decision.mode === 'none' ? 'No aplica' : Risk.intervalLabel(decision.value, decision.unit)) + ' · ' + (item.applied_at ? 'Aplicada al plan' : 'Sin cambiar el plan') + ' · ' + decision.reason : 'Pendiente de aprobación') + '</p>'
    + '<button class="action-button compact secondary" type="button" data-action="risk-history-detail" data-id="' + item.id + '">Ver evidencia</button>'
    + (editable && item.status === 'submitted' ? '<button class="action-button compact secondary" type="button" data-action="risk-review" data-id="' + item.id + '">Revisar / aprobar</button>' : '') + '</div>';
}

function openRiskHistoryDetail(id) {
  const item = (state.riskAssessments || []).find((row) => row.id === id);
  if (!item) return;
  openModal('<div class="modal risk-method" role="dialog" aria-modal="true" aria-label="Evidencia de evaluación"><div class="modal-header"><h2>Evidencia registrada</h2><button class="icon-button secondary" type="button" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body">'
    + '<p><strong>' + escapeHtml(Risk.kinds[item.kind].label) + '</strong> · ' + escapeHtml(item.policy_version) + '</p><dl>'
    + Risk.questions.map((question) => '<dt>' + question.label + '</dt><dd>' + escapeHtml(question.options[item.input.answers[question.id] - 1] || 'Sin respuesta') + '</dd>').join('') + '</dl>'
    + '<h3>Fundamento</h3><p>' + escapeHtml(item.input.evidence) + '</p><p>Requisito: ' + escapeHtml(item.input.requirementRef || 'No identificado / por confirmar') + '</p><p>Historial: ' + escapeHtml(item.input.historyRef || 'Sin referencia') + '</p><p>No aplicabilidad: ' + escapeHtml(item.input.exemptionEvidence || 'No declarada') + '</p>'
    + riskResultHtml(item.kind, item.input) + '</div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="risk-history-back" data-id="' + id + '">Volver a evaluación</button></div></div>');
}

function openRiskAssessment(equipmentId, kind = 'maintenance') {
  const equipment = getEquipment(equipmentId);
  if (!equipment || !Risk.kinds[kind]) return;
  const latest = latestRisk(equipmentId, kind);
  const input = latest?.input || { answers: {}, applicable: 'yes', requirement: 'unknown' };
  const history = (state.riskAssessments || []).filter((item) => item.equipment_id === equipmentId && item.kind === kind);
  const config = Risk.kinds[kind];
  const plan = riskPlan(equipment, kind, latest);
  const editable = canEditData() && !state.riskError;
  const planOptions = equipment.plans.filter((p) => !isMaintenanceExemptionService(p.type) && (kind === 'maintenance' ? isMaintenanceService(p.type) : kind === 'verification' ? /verifica|monitoreo/i.test(p.type) : kind === 'calibration' ? /calibr/i.test(p.type) : p.type === config.service));
  openModal('<form class="modal risk-modal" role="dialog" aria-modal="true" aria-label="Evaluación de frecuencias" data-risk-form data-equipment="' + escapeHtml(equipmentId) + '" data-kind="' + kind + '"><div class="modal-header"><div><span class="eyebrow">' + escapeHtml(equipment.assetTag) + ' · ' + escapeHtml(equipment.name) + '</span><h2>' + config.label + '</h2></div><button type="button" class="icon-button secondary" title="Cerrar" data-action="close-modal">' + icon('x') + '</button></div>'
    + '<div class="modal-body risk-form-layout"><fieldset class="risk-questions" ' + (!editable ? 'disabled' : '') + '><legend>Condición de uso y evidencia</legend>'
    + Risk.questions.map((q) => riskSelect(q.label, q.id, q.options.map((label, i) => [i + 1, (i + 1) + ' · ' + label]), input.answers[q.id])).join('')
    + riskSelect('¿Aplica esta disciplina?', 'applicable', [['yes','Sí, requiere control periódico'],['no','No aplica; justificar técnicamente']], input.applicable)
    + riskSelect('¿Hay un intervalo máximo obligatorio del fabricante, método o requisito interno?', 'requirement', [['unknown','Por confirmar'],['none','Revisado: no se identificó un máximo obligatorio'],['required','Sí: existe un máximo documentado']], input.requirement)
    + field('Máximo permitido (' + (config.unit === 'days' ? 'días' : 'meses') + ')', 'maxInterval', input.maxInterval || '', 'number')
    + field('Referencia fabricante / método / requisito Coca-Cola', 'requirementRef', input.requirementRef || '')
    + '<div class="control"><label for="risk-evidence">Uso previsto, evidencia y fundamento</label><textarea id="risk-evidence" name="evidence" required>' + escapeHtml(input.evidence || '') + '</textarea></div>'
    + field('Referencia de ciclos conformes / certificados / controles', 'historyRef', input.historyRef || '')
    + '<div class="control"><label for="risk-exemption">Justificación y evidencia de no aplicabilidad</label><textarea id="risk-exemption" name="exemptionEvidence">' + escapeHtml(input.exemptionEvidence || '') + '</textarea></div>'
    + riskSelect('Servicio vinculado del plan maestro', 'plan_type', [['', 'Nuevo: ' + config.service], ...planOptions.map((p) => [p.type, p.type])], latest?.plan_type || (plan && !isMaintenanceExemptionService(plan.type) ? plan.type : ''), false)
    + (plan && isMaintenanceService(plan.type) && /calibr/i.test(plan.type) ? '<div class="risk-notice">Servicio combinado: aplicar una frecuencia modifica calibración y mantención en esta misma regla. Para definir intervalos diferentes, separa los servicios en el plan maestro.</div>' : '')
    + '</fieldset><aside class="risk-result" id="riskLiveResult" aria-live="polite">' + riskResultHtml(kind, input) + '</aside>'
    + '<section class="risk-history"><h3>Historial de decisiones</h3>' + (history.length ? history.map((item) => riskHistoryRow(item, editable)).join('') : emptyState('Sin evaluaciones previas. Las respuestas no se completan automáticamente a partir de la frecuencia vigente.')) + '</section></div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="close-modal">Cerrar</button>'
    + (editable ? '<button class="action-button" type="submit">' + icon('save') + ' Guardar nueva evaluación</button>' : '') + '</div></form>');
}

async function saveRiskAssessment(form) {
  if (!canEditData() || riskSaveBusy || state.riskError) return;
  const input = readRiskInput(form);
  const result = Risk.calculate(form.dataset.kind, input);
  if (!result.complete) return showToast('Responde todos los criterios.');
  riskSaveBusy = true;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const equipment = getEquipment(form.dataset.equipment);
    const target = form.elements.plan_type.value || Risk.kinds[form.dataset.kind].service;
    const payload = { equipment_id: equipment.id, kind: form.dataset.kind, input, result, policy_version: Risk.version, plan_type: target,
      plan_snapshot: equipment.plans.filter((p) => p.type === target || (form.dataset.kind === 'maintenance' && (isMaintenanceService(p.type) || isMaintenanceExemptionService(p.type)))).map((p) => planToRow(equipment.id, p)) };
    requireSupabaseResponse(await supabaseClient.from('equipment_risk_assessments').insert(payload));
    await refreshRemoteState();
    closeModal();
    openRiskAssessment(equipment.id, form.dataset.kind);
    showToast(result.approvable ? 'Evaluación registrada. El plan vigente no se modificó.' : 'Evaluación registrada; falta evidencia antes de aprobar.');
  } catch (error) { showToast(error.message || 'No se pudo guardar la evaluación.'); }
  finally { riskSaveBusy = false; button.disabled = false; }
}

function openRiskReview(id) {
  if (!canEditData()) return;
  const assessment = (state.riskAssessments || []).find((item) => item.id === id);
  if (!assessment || assessment.status !== 'submitted') return;
  const result = Risk.calculate(assessment.kind, assessment.input);
  if (!result.approvable) return showToast(result.blockers?.[0] || 'Falta completar la evidencia.');
  const equipment = getEquipment(assessment.equipment_id);
  const plan = riskPlan(equipment, assessment.kind, assessment);
  const execution = plan?.lastDone && parseLocalDate(plan.lastDone);
  const suggested = result.mode !== 'none' && execution ? dateInputValue(advancePlanDate(execution,
    { frequencyDays: result.unit === 'days' ? result.value : null, frequencyMonths: result.value })) : '';
  const initialDue = suggested && (!plan?.nextDue || suggested < plan.nextDue) ? suggested : plan?.nextDue || '';
  openModal('<form class="modal small" role="dialog" aria-modal="true" aria-label="Aprobar frecuencia" data-risk-review data-id="' + id + '"><div class="modal-header"><h2>Aprobar frecuencia</h2><button class="icon-button secondary" type="button" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body"><p><strong>' + escapeHtml(equipment.assetTag + ' · ' + Risk.kinds[assessment.kind].label) + '</strong></p><p>Recomendación: ' + escapeHtml(result.label) + ' · ' + result.score + '/100</p>'
    + (result.mode !== 'none' ? field('Intervalo aprobado (' + (result.unit === 'days' ? 'días' : 'meses') + ')', 'value', result.value, 'number', true) : '<input type="hidden" name="value" value="" />')
    + '<div class="control"><label for="risk-decision">Fundamento de la decisión</label><textarea name="reason" id="risk-decision" required></textarea></div>'
    + field('Revisar evaluación a más tardar', 'review_due', dateInputValue(addMonthsPreservingDay(todayDate(), 12)), 'date', true)
    + '<label class="risk-check"><input type="checkbox" name="apply" /> Aplicar al plan maestro en esta aprobación</label>'
    + field('Próximo vencimiento (si se aplica un servicio periódico)', 'next_due', initialDue, 'date')
    + '<div class="risk-notice">Aplicar conserva los eventos históricos. Una exención suspende la regla anterior, sin borrarla. Las tareas planificadas existentes no se reprograman automáticamente.</div></div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="close-modal">Cancelar</button><button class="action-button" type="submit">' + icon('check') + ' Aprobar</button></div></form>');
}

async function saveRiskReview(form) {
  if (!canEditData() || riskSaveBusy) return;
  const data = Object.fromEntries(new FormData(form));
  const item = state.riskAssessments.find((row) => row.id === form.dataset.id);
  if (!item) return;
  const result = Risk.calculate(item.kind, item.input);
  if (!result.approvable) return showToast('La evaluación no está lista para aprobar.');
  if (data.apply && result.mode !== 'none' && !data.next_due) return showToast('Indica el próximo vencimiento.');
  if (data.apply && !confirm('¿Aprobar y aplicar esta frecuencia al plan maestro? Se conservará el historial. Las tareas ya agendadas mantienen sus fechas.')) return;
  riskSaveBusy = true;
  form.querySelector('[type="submit"]').disabled = true;
  try {
    requireSupabaseResponse(await supabaseClient.rpc('approve_equipment_risk', { p_id: item.id, p_value: result.mode === 'none' ? null : Number(data.value), p_reason: data.reason.trim(), p_review_due: data.review_due, p_apply: Boolean(data.apply), p_next_due: data.next_due || null }));
    await refreshRemoteState();
    closeModal();
    openRiskAssessment(item.equipment_id, item.kind);
    showToast(data.apply ? 'Frecuencia aprobada y aplicada al plan maestro.' : 'Frecuencia aprobada. Plan vigente sin cambios.');
  } catch (error) { showToast(error.message || 'No se pudo aprobar la evaluación.'); }
  finally { riskSaveBusy = false; form.querySelector('[type="submit"]').disabled = false; }
}

function openRiskMethod() {
  openModal('<div class="modal risk-method" role="dialog" aria-modal="true" aria-label="Metodología"><div class="modal-header"><h2>Metodología y límites</h2><button class="icon-button secondary" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body"><p><strong>' + Risk.version + ' · Política interna propuesta</strong></p><p>Inspirada en los factores de ILAC-G24/OIML D 10 y las guías OMS. No constituye certificación ISO 17025 ni reemplaza los requisitos del fabricante, del método o de Coca-Cola.</p><p>Niveles 1 a 5, ponderados por disciplina. Riesgo normalizado de 0 a 100; cortes en 25, 50 y 75.</p><div class="table-wrap"><table><thead><tr><th>Disciplina</th><th>0–24</th><th>25–49</th><th>50–74</th><th>75–100</th></tr></thead><tbody>' + Object.values(Risk.kinds).map((kind) => '<tr><th>' + kind.label + '</th>' + kind.bands.map((value) => '<td>' + Risk.intervalLabel(value, kind.unit) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div><p>Los requisitos documentados siempre limitan el intervalo. Sin dos ciclos conformes no se recomienda superar 12 meses; ampliar un intervalo vigente exige evidencia de estabilidad. Una desviación reciente limita la recomendación a 6 meses. En verificación, impacto alto exige control diario / día de uso.</p><p>“No aplica” exige evidencia, ausencia de obligación y compatibilidad con el riesgo y función del equipo. Calificación incluye revisión después de cambios. Un backup mantiene controles de almacenamiento y antes de uso. La matriz no modifica la autorización operacional por sí sola.</p><h3>Referencias técnicas</h3><ul>' + Risk.sourceLinks.map((source) => '<li><a target="_blank" rel="noopener noreferrer" href="' + source.url + '">' + source.label + '</a></li>').join('') + '</ul></div></div>');
}

function exportRiskCsv() {
  const rows = riskFilteredEquipments().flatMap((equipment) => Object.entries(Risk.kinds).map(([kind, config]) => {
    const item = latestRisk(equipment.id, kind);
    const result = item && Risk.calculate(kind, item.input);
    const plan = riskPlan(equipment, kind, item);
    return [equipment.assetTag, equipment.name, equipment.location, config.label, plan ? planFrequencyLabel(plan) : 'Sin plan', result?.score ?? '', result?.label || 'Sin evaluar', riskComparison(equipment, kind, item).label, item?.decision?.reason || '', item?.review_due || ''];
  }));
  const safe = (value) => '"' + String(value ?? '').replace(/^(\s*[=+@-]|[\t\r\n])/, (c) => "'" + c).replace(/"/g, '""') + '"';
  const csv = [['Código','Equipo','Área','Disciplina','Vigente','Riesgo','Recomendación','Estado','Decisión','Revisar antes'], ...rows].map((row) => row.map(safe).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = 'evaluaciones-frecuencias-' + dateInputValue() + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'assess-equipment') openRiskAssessment(button.dataset.id, button.dataset.kind);
  if (action === 'open-risk-view') setActiveView('evaluaciones');
  if (action === 'risk-review') openRiskReview(button.dataset.id);
  if (action === 'risk-history-detail') openRiskHistoryDetail(button.dataset.id);
  if (action === 'risk-history-back') { const item = state.riskAssessments.find((row) => row.id === button.dataset.id); if (item) openRiskAssessment(item.equipment_id, item.kind); }
  if (action === 'risk-method') openRiskMethod();
  if (action === 'risk-export' && canExportData()) exportRiskCsv();
  if (action === 'risk-kind') { riskUi.kind = button.dataset.kind; riskUi.page = 1; renderEvaluaciones(); }
  if (action === 'risk-page') { riskUi.page += Number(button.dataset.step); renderRiskRows(); }
  if (action === 'risk-reload') { button.disabled = true; try { await refreshRemoteState(); } catch (error) { showToast(error.message); } finally { button.disabled = false; } }
});
document.addEventListener('input', (event) => {
  if (event.target.id === 'riskSearch') { riskUi.search = event.target.value; riskUi.page = 1; renderRiskRows(); }
  const form = event.target.closest('[data-risk-form]');
  if (form) $('#riskLiveResult').innerHTML = riskResultHtml(form.dataset.kind, readRiskInput(form));
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'riskArea') riskUi.area = event.target.value;
  else if (event.target.id === 'riskStatus') riskUi.status = event.target.value;
  else return;
  riskUi.page = 1; renderRiskRows();
});
document.addEventListener('submit', (event) => {
  if (event.target.matches('[data-risk-form]')) { event.preventDefault(); saveRiskAssessment(event.target); }
  if (event.target.matches('[data-risk-review]')) { event.preventDefault(); saveRiskReview(event.target); }
});

document.addEventListener('keydown', (event) => {
  const modal = $('#modalRoot.open .risk-modal, #modalRoot.open .risk-method, #modalRoot.open [data-risk-review]');
  if (!modal || event.key !== 'Tab') return;
  const focusable = [...modal.querySelectorAll('button, input, select, textarea, a[href], summary')].filter((element) => !element.matches(':disabled') && element.getClientRects().length);
  const first = focusable[0]; const last = focusable.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});

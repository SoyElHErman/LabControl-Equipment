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
    const drafts = [];
    for (let start = 0; ; start += 1000) {
      const batch = requireSupabaseResponse(await supabaseClient.from('equipment_risk_drafts').select('*').order('equipment_id').order('kind').range(start, start + 999));
      drafts.push(...batch);
      if (batch.length < 1000) break;
    }
    return { rows, drafts, error: '' };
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
      const current = riskIndex.get(key);
      if (!current || (item.status === 'approved' && (current.status !== 'approved' || item.approved_at > current.approved_at))) riskIndex.set(key, item);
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
  if (kind === 'verification' && assessment.policy_version === 'HG-RISK-1') return { label: 'Evaluación histórica · revisar', tone: 'warning', status: 'review' };
  const result = Risk.calculate(kind, assessment.input, assessment.policy_version);
  if (!result.complete || !result.approvable) return { label: 'Falta evidencia', tone: 'warning', status: 'incomplete' };
  const plan = riskPlan(equipment, kind, assessment);
  const decision = assessment.status === 'approved' ? assessment.decision : null;
  const value = decision?.value ?? result.value;
  const unit = decision?.unit || result.unit;
  const none = (decision?.mode || result.mode) === 'none';
  const mode = decision?.mode || result.mode;
  const same = mode === 'before_use' ? plan?.beforeEachUse && !plan.nextDue && !plan.frequencyDays
    : none ? kind === 'maintenance' ? hasMaintenanceExemption(equipment) : !plan
    : plan && !isMaintenanceExemptionService(plan.type) && (kind !== 'verification' || Boolean(plan.beforeEachUse) === Boolean(decision?.beforeEachUse ?? result.beforeEachUse)) && (unit === 'days' ? Number(plan.frequencyDays) === value : !plan.frequencyDays && plan.frequencyMonths === value);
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
  equipments = dashboardEquipments(equipments);
  if (state.riskError) return '<div class="risk-notice" role="alert">Evaluaciones: sin información disponible. <button class="action-button compact secondary" type="button" data-action="open-risk-view">Ver estado / reintentar</button></div>';
  const stats = riskStats(equipments);
  const profiles = equipments.filter((equipment) => {
    const rows = Object.keys(Risk.kinds).map((kind) => latestRisk(equipment.id, kind));
    if (rows.some((row) => !row)) return false;
    return rows.every((row) => row.status === 'approved');
  }).length;
  return '<div class="risk-coverage"><div><span class="eyebrow">Control de frecuencias</span><h3>' + profiles + ' de ' + equipments.length + ' equipos con las cuatro evaluaciones aprobadas</h3>'
    + '<p>' + (stats.total - stats.pending) + ' resultados registrados · ' + stats.differences + ' diferencias · ' + stats.aligned + ' aprobados y alineados</p></div>'
    + '<progress aria-label="Cobertura de evaluación integral" value="' + profiles + '" max="' + (equipments.length || 1) + '"></progress>'
    + '<button class="action-button secondary" data-action="open-risk-view" type="button">' + icon('shield') + ' Evaluaciones</button></div>';
}

function renderRiskFicha(equipment) {
  if (state.riskError) return '<section class="risk-ficha"><h2>Evaluación de frecuencias</h2><div class="risk-notice">' + escapeHtml(state.riskError) + '</div></section>';
  return '<section class="risk-ficha"><div class="section-title"><h2>' + icon('shield') + ' Evaluación de frecuencias</h2></div><div class="risk-notice">Verificación configurable: mensual (30 días), semanal o diaria. Las aprobaciones históricas conservan su criterio hasta una nueva evaluación.</div><div class="risk-ficha-grid">'
    + Object.entries(Risk.kinds).map(([kind, config]) => {
      const assessment = latestRisk(equipment.id, kind);
      const comparison = riskComparison(equipment, kind, assessment);
      const result = assessment && Risk.calculate(kind, assessment.input, assessment.policy_version);
      const decision = assessment?.decision;
      const approved = assessment?.status === 'approved';
      return '<div class="risk-ficha-item"><strong>' + config.label + '</strong><span class="badge ' + comparison.tone + '">' + comparison.label + '</span><p>'
        + (result?.complete ? escapeHtml(approved && decision ? Risk.resultLabel(decision) : result.label) + ' · ' + result.score + '/100' : 'Sin información suficiente')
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
        const result = assessment && Risk.calculate(kind, assessment.input, assessment.policy_version);
        const comparison = riskComparison(eq, kind, assessment);
        const plan = riskPlan(eq, kind, assessment);
        const current = plan ? isMaintenanceExemptionService(plan.type) ? 'No requiere' : planFrequencyLabel(plan) : 'Sin plan';
        const draft = (state.riskDrafts || []).find((row) => row.equipment_id === eq.id && row.kind === kind);
        return '<td><span class="risk-current">Vigente: ' + escapeHtml(current) + '</span><button type="button" class="risk-cell-button" data-action="assess-equipment" data-id="' + escapeHtml(eq.id) + '" data-kind="' + kind + '"><span class="badge ' + comparison.tone + '">' + comparison.label + '</span><span>'
          + (result?.complete ? result.score + '/100 · ' + escapeHtml(result.label) : canEditData() ? '+ Evaluar' : 'Sin evaluación') + '</span>' + (draft && draft.revision !== draft.submitted_revision ? '<small>Borrador en curso</small>' : '') + '</button></td>';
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
  const selectedText = options.find(([key]) => String(value) === String(key))?.[1] || '';
  return '<div class="control"><label for="risk-' + name + '">' + label + '</label><select id="risk-' + name + '" name="' + name + '" ' + (required ? 'required' : '') + '><option value="">Seleccionar</option>' + options.map(([key, text]) => '<option value="' + escapeHtml(key) + '" ' + (String(value) === String(key) ? 'selected' : '') + '>' + escapeHtml(text) + '</option>').join('') + '</select><span class="risk-selected-description">' + escapeHtml(selectedText) + '</span></div>';
}

function riskTextArea(label, name, value = '') {
  return '<div class="control"><label for="risk-' + escapeHtml(name) + '">' + escapeHtml(label) + '</label><textarea id="risk-' + escapeHtml(name) + '" name="' + escapeHtml(name) + '" rows="3">' + escapeHtml(value) + '</textarea></div>';
}

function readRiskInput(form, kind = 'maintenance') {
  const data = Object.fromEntries(new FormData(form));
  const value = (field) => data[kind + '_' + field] || '';
  return {
    answers: Object.fromEntries(Risk.questions.filter((q) => data[q.id] !== '').map((q) => [q.id, Number(data[q.id])])),
    context: data.context || '', evidence: [data.context, value('evidence')].filter(Boolean).join('\n'),
    applicable: kind === 'verification' ? 'yes' : value('applicable'),
    requirement: value('requirement'), maxInterval: value('maxInterval'),
    requirementRef: value('requirementRef'), historyRef: value('historyRef'),
    exemptionEvidence: value('exemptionEvidence'), additionalCheck: value('additionalCheck') || 'risk',
    ...(kind === 'verification' ? { verificationPolicy: 'calendar-v3', verificationFrequency: value('verificationFrequency'), frequencyReason: value('frequencyReason') } : {}),
    criterionEvidence: Object.fromEntries(Risk.questions.map((q) => [q.id, data['evidence_' + q.id] || '']))
  };
}
function riskResultHtml(kind, input, policyVersion = input.verificationPolicy === 'calendar-v3' ? 'HG-RISK-3' : Risk.version) {
  const result = Risk.calculate(kind, input, policyVersion);
  if (!result.complete) return '<span class="eyebrow">Resultado preliminar</span><h3>Sin información suficiente</h3><p>' + (Risk.questions.length - result.missing.length) + ' de ' + Risk.questions.length + ' criterios respondidos.</p>';
  return '<span class="eyebrow">Recomendación · ' + escapeHtml(policyVersion) + '</span><div class="risk-score"><strong>' + result.score + '<small>/100</small></strong><span class="badge ' + ['success','info','warning','danger'][result.band] + '">' + result.risk + '</span></div><h3>' + escapeHtml(result.label) + '</h3><progress aria-label="Puntuación de riesgo" value="' + result.score + '" max="100"></progress>'
    + '<ul>' + [...result.reasons, ...result.blockers].map((reason) => '<li>' + escapeHtml(reason) + '</li>').join('') + '</ul>'
    + '<details><summary>Desglose de la puntuación</summary><table class="risk-score-table"><thead><tr><th>Criterio</th><th>Nivel</th><th>Peso</th><th>Puntos</th></tr></thead><tbody>' + result.contributions.map((part) => '<tr><td>' + escapeHtml(Risk.questions.find((q) => q.id === part.id).label) + '</td><td>' + part.value + '</td><td>' + part.weight + '</td><td>' + part.points + '</td></tr>').join('') + '</tbody></table><p>100 × Σ((nivel − 1) × peso) / Σ(4 × peso). Umbrales: 25, 50 y 75. Intervalos propuestos internos, sujetos a límites documentados.</p></details>';
}

function riskHistoryRow(item, editable) {
  const decision = item.decision;
  const approval = item.approved_by ? state.users.find((user) => user.id === item.approved_by)?.name || 'Usuario registrado' : '';
  const selected = latestRisk(item.equipment_id, item.kind);
  const currentApproval = item.status === 'approved' && selected?.id === item.id;
  const newest = (state.riskAssessments || []).find((row) => row.equipment_id === item.equipment_id && row.kind === item.kind);
  const reviewable = item.status === 'submitted' && newest?.id === item.id && (!selected?.approved_at || item.created_at > selected.approved_at);
  const label = currentApproval ? 'Aprobada vigente' : item.status === 'approved' ? 'Aprobación anterior' : reviewable ? 'Propuesta pendiente' : 'Revisión histórica · no vigente';
  return '<div class="risk-history-row"><div><strong>' + Risk.kinds[item.kind].label + ' · ' + label + '</strong>'
    + '<span>' + escapeHtml(new Date(item.created_at).toLocaleString('es-CL')) + ' · ' + escapeHtml(state.users.find((user) => user.id === item.created_by)?.name || 'Usuario registrado') + '</span>'
    + (approval ? '<span>Aprobó: ' + escapeHtml(approval) + ' · ' + escapeHtml(new Date(item.approved_at).toLocaleString('es-CL')) + '</span>' : '') + '</div>'
    + (item.input.source_maintenance_assessment_id ? '<p>Recomendación generada desde el cuestionario de mantenimiento. Requisitos y evidencia de esta disciplina pendientes de revisión.</p>' : '')
    + '<p>' + escapeHtml(decision ? Risk.resultLabel(decision) + ' · ' + (item.applied_at ? 'Aplicada al plan' : 'Sin cambiar el plan') + ' · ' + decision.reason : 'Pendiente de aprobación') + '</p>'
    + '<button class="action-button compact secondary" type="button" data-action="risk-history-detail" data-id="' + item.id + '">Ver evidencia</button>'
    + (editable && reviewable ? '<button class="action-button compact secondary" type="button" data-action="risk-review" data-id="' + item.id + '">Revisar / aprobar</button>' : '') + '</div>';
}

function openRiskHistoryDetail(id) {
  const item = (state.riskAssessments || []).find((row) => row.id === id);
  if (!item) return;
  const questions = item.input.matrixVersion ? Risk.questionsFor(item.kind) : Risk.questions;
  const weightIndex = Object.keys(Risk.kinds).indexOf(item.kind);
  openModal('<div class="modal risk-method" role="dialog" aria-modal="true" aria-label="Evidencia de evaluación"><div class="modal-header"><h2>Evidencia registrada</h2><button class="icon-button secondary" type="button" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body">'
    + '<p><strong>' + escapeHtml(Risk.kinds[item.kind].label) + '</strong> · ' + escapeHtml(item.policy_version) + (item.input.matrixVersion ? ' · ' + escapeHtml(item.input.matrixVersion) : ' · Cuestionario histórico') + '</p><table class="risk-evidence-table"><thead><tr><th>Criterio</th><th>Respuesta y evidencia</th><th>Peso / puntos</th></tr></thead><tbody>'
    + questions.map((question) => '<tr><th scope="row">' + escapeHtml(question.label) + '</th><td>' + escapeHtml(question.options[item.input.answers[question.id] - 1] || 'Sin respuesta') + (item.input.criterionEvidence?.[question.id] ? '<p>' + escapeHtml(item.input.criterionEvidence[question.id]) + '</p>' : '') + '</td><td>' + question.weights[weightIndex] + ' / ' + ((item.input.answers[question.id] - 1) * question.weights[weightIndex]) + '</td></tr>').join('') + '</tbody></table>'
    + '<h3>Fundamento</h3><p>' + escapeHtml(item.input.evidence) + '</p>' + (item.input.frequencyReason ? '<p>Frecuencia elegida: ' + escapeHtml(item.input.frequencyReason) + '</p>' : '') + '<p>Requisito: ' + escapeHtml(item.input.requirementRef || 'No identificado / por confirmar') + '</p><p>Historial: ' + escapeHtml(item.input.historyRef || 'Sin referencia') + '</p><p>No aplicabilidad: ' + escapeHtml(item.input.exemptionEvidence || 'No declarada') + '</p>'
    + '<p>Equipo: ' + escapeHtml(getEquipment(item.equipment_id)?.name || item.equipment_id) + ' · Registro: ' + escapeHtml(item.id) + '</p><p>Fecha: ' + escapeHtml(new Date(item.created_at).toLocaleString('es-CL')) + ' · ' + escapeHtml(item.status === 'approved' ? 'Aprobada: ' + new Date(item.approved_at).toLocaleString('es-CL') + ' · ' + (state.users.find((u) => u.id === item.approved_by)?.name || 'Usuario registrado') : 'Sin aprobación') + '</p>'
    + (item.decision ? '<p>Decisión: ' + escapeHtml(Risk.resultLabel(item.decision)) + ' · ' + escapeHtml(item.decision.reason) + ' · Revisión: ' + escapeHtml(item.review_due) + '</p>' : '')
    + riskFrequencyBands(item.kind, item.result?.band, item.policy_version) + riskResultHtml(item.kind, item.input, item.policy_version) + '</div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="risk-history-back" data-id="' + id + '">Volver a evaluación</button><button class="action-button secondary" type="button" data-action="risk-print">' + icon('download') + ' Imprimir / PDF</button></div></div>');
}

function renderRiskScope(equipment, kind, editable, expanded, source) {
  const config = Risk.kinds[kind];
  const latest = source || latestRisk(equipment.id, kind);
  const input = latest?.input || { applicable: 'yes', requirement: 'unknown' };
  const plan = riskPlan(equipment, kind, latest);
  const options = equipment.plans.filter((p) => !isMaintenanceExemptionService(p.type) && (kind === 'maintenance' ? isMaintenanceService(p.type) : kind === 'verification' ? /verifica|monitoreo/i.test(p.type) : kind === 'calibration' ? /calibr/i.test(p.type) : p.type === config.service));
  const prefix = kind + '_';
  const evidence = String(input.evidence || '');
  const contextPrefix = input.context ? input.context + '\n' : '';
  const specificEvidence = contextPrefix && evidence.startsWith(contextPrefix) ? evidence.slice(contextPrefix.length).trim() : evidence;
  return '<details class="risk-scope" ' + (expanded ? 'open' : '') + '><summary>' + config.label + '</summary><div class="risk-scope-fields">'
    + (kind === 'verification' ? riskSelect('Frecuencia de verificación elegida', prefix + 'verificationFrequency', [['30','Mensual (30 días)'],['7','Semanal'],['1','Diaria']], input.verificationFrequency || '')
      + riskTextArea('Fundamento de la frecuencia elegida', prefix + 'frequencyReason', input.frequencyReason || '')
      : riskSelect('¿Aplica esta disciplina?', prefix + 'applicable', [['yes','Sí'],['no','No aplica; justificar técnicamente']], input.applicable))
    + riskSelect('¿Existe un intervalo máximo obligatorio?', prefix + 'requirement', [['unknown','Por confirmar'],['none','Revisado: no se identificó un máximo obligatorio'],['required','Sí, existe un máximo documentado']], input.requirement)
    + field('Máximo permitido (' + (config.unit === 'days' ? 'días del control adicional' : 'meses') + ')', prefix + 'maxInterval', input.maxInterval || '', 'number')
    + riskTextArea('Referencia fabricante / método / requisito interno', prefix + 'requirementRef', input.requirementRef || '')
    + riskTextArea('Evidencia específica / procedimiento de aceptación', prefix + 'evidence', specificEvidence)
    + riskTextArea('Referencia de ciclos conformes de esta disciplina', prefix + 'historyRef', input.historyRef || '')
    + (kind === 'verification' ? '' : riskTextArea('Justificación y evidencia de no aplicabilidad', prefix + 'exemptionEvidence', input.exemptionEvidence || ''))
    + riskSelect('Servicio vinculado del plan maestro', prefix + 'plan_type', [['','Nuevo: ' + config.service], ...options.map((p) => [p.type, p.type])], latest?.plan_type || (plan && !isMaintenanceExemptionService(plan.type) ? plan.type : ''), false)
    + (plan && isMaintenanceService(plan.type) && /calibr/i.test(plan.type) ? '<div class="risk-notice">Servicio combinado: una frecuencia aplicada afecta calibración y mantenimiento. Separa las reglas si necesitas intervalos distintos.</div>' : '')
    + '</div></details>';
}

function riskFrequencyBands(kind, selected, policyVersion = kind === 'verification' ? 'HG-RISK-3' : Risk.version) {
  const tones = ['success', 'info', 'warning', 'danger'];
  const legacy = policyVersion === 'HG-RISK-1';
  const calendar = policyVersion === 'HG-RISK-3';
  const bands = kind === 'verification' ? calendar ? [30,7,7,1] : legacy ? [30,7,1,1] : Risk.kinds[kind].bands : Risk.kinds[kind].bands;
  return '<table class="risk-bands risk-score-table"><caption>Riesgo y frecuencia orientativa · política interna ' + escapeHtml(policyVersion) + '</caption><thead><tr><th>Puntaje</th><th>Nivel de riesgo</th><th>Frecuencia base</th></tr></thead><tbody>'
    + bands.map((value, i) => '<tr class="risk-band-' + tones[i] + (selected === i ? ' selected' : '') + '"><td>' + ['0–24', '25–49', '50–74', '75–100'][i] + (selected === i ? ' · Actual' : '') + '</td><td>' + ['Bajo', 'Moderado', 'Alto', 'Muy alto'][i] + '</td><td>' + escapeHtml(kind === 'verification' && !legacy && !calendar ? 'Antes de cada uso' + (value ? ' + ' + Risk.intervalLabel(value, 'days') : '') : Risk.intervalLabel(value, Risk.kinds[kind].unit)) + '</td></tr>').join('')
    + '</tbody></table><p class="risk-footnote">Prevalecen los requisitos documentados y las restricciones del historial. La no aplicabilidad requiere justificación; nunca se asigna por puntaje bajo. En calificación también se revisan cambios, reparaciones y traslados.</p>';
}

function riskWorkingSource(equipmentId, kind) {
  const draft = (state.riskDrafts || []).find((row) => row.equipment_id === equipmentId && row.kind === kind);
  const newest = (state.riskAssessments || []).find((row) => row.equipment_id === equipmentId && row.kind === kind);
  return { draft, source: draft || newest };
}

function riskApprovedSummary(equipmentId) {
  return '<section class="risk-approved"><h3>Decisiones aprobadas vigentes</h3><div class="risk-approved-grid">' + Object.entries(Risk.kinds).map(([kind, config]) => {
    const item = latestRisk(equipmentId, kind);
    return '<div><span>' + config.label + '</span><strong>' + escapeHtml(item?.status === 'approved' ? Risk.resultLabel(item.decision || item.result) : 'Sin aprobación') + '</strong>'
      + (item?.status === 'approved' ? '<small>' + (item.applied_at ? 'Aplicada al plan' : 'Aprobada · no aplicada') + ' · ' + escapeHtml(new Date(item.approved_at).toLocaleDateString('es-CL')) + '</small><button class="risk-equipment-link" type="button" data-action="risk-history-detail" data-id="' + item.id + '">Ver evidencia</button>' : '') + '</div>';
  }).join('') + '</div></section>';
}

function openRiskAssessment(equipmentId, kind = 'maintenance') {
  const equipment = getEquipment(equipmentId);
  if (!equipment || !Risk.kinds[kind]) return;
  const { draft, source } = riskWorkingSource(equipmentId, kind);
  const input = source?.input || { answers: {}, applicable: 'yes', requirement: 'unknown' };
  const editable = canEditData() && !state.riskError;
  const history = (state.riskAssessments || []).filter((item) => item.equipment_id === equipmentId && item.kind === kind);
  const approved = latestRisk(equipmentId, kind);
  const newest = history[0];
  const pending = newest?.status === 'submitted' && (!approved?.approved_at || newest.created_at > approved.approved_at) ? newest : null;
  const weightIndex = Object.keys(Risk.kinds).indexOf(kind);
  openModal('<form novalidate class="modal risk-modal risk-independent" role="dialog" aria-modal="true" aria-label="Evaluación de frecuencias" data-risk-form data-equipment="' + escapeHtml(equipmentId) + '" data-kind="' + kind + '" data-revision="' + (draft?.revision || 0) + '"><div class="modal-header"><div><span class="eyebrow">' + escapeHtml(equipment.assetTag + ' · ' + equipment.name) + '</span><h2>Evaluación de frecuencias</h2></div><button type="button" class="icon-button secondary" title="Cerrar" data-action="close-modal">' + icon('x') + '</button></div>'
    + riskApprovedSummary(equipmentId) + '<div class="modal-body">'
    + '<nav class="risk-tabs" aria-label="Matrices de evaluación">' + Object.entries(Risk.kinds).map(([key, config]) => '<button type="button" data-action="risk-matrix-tab" data-kind="' + key + '" aria-pressed="' + (key === kind) + '" class="' + (key === kind ? 'active' : '') + '">' + config.label + '</button>').join('') + '</nav>'
    + '<div class="risk-work-heading"><div><h3>' + Risk.kinds[kind].label + '</h3><p>' + (draft ? 'Borrador guardado · ' + escapeHtml(new Date(draft.updated_at).toLocaleString('es-CL')) : source ? 'Antecedentes recuperados; confirma las respuestas de esta disciplina.' : 'Nueva evaluación independiente') + '</p></div>'
    + (pending ? '<button class="action-button secondary" type="button" data-action="risk-review" data-id="' + pending.id + '">Revisar propuesta enviada</button>' : '') + '</div>'
    + '<div class="risk-independent-layout"><fieldset class="risk-questions" ' + (!editable ? 'disabled' : '') + '><legend>Matriz de evaluación</legend><table class="risk-matrix"><thead><tr><th>Criterio</th><th>Evaluación y evidencia</th><th>Peso</th><th>Puntos</th></tr></thead><tbody>'
    + Risk.questionsFor(kind).map((q, i) => '<tr><th scope="row"><span class="risk-row-number">' + (i + 1) + '</span>' + escapeHtml(q.label) + '</th><td>' + riskSelect(q.label, q.id, q.options.map((label, n) => [n + 1, (n + 1) + ' · ' + label]), input.answers?.[q.id], false)
      + '<details class="risk-criterion-evidence"><summary>Evidencia del criterio</summary>' + riskTextArea('Referencia o evidencia · criterio ' + (i + 1), 'evidence_' + q.id, input.criterionEvidence?.[q.id] || '') + '</details></td><td>' + q.weights[weightIndex] + '</td><td data-risk-points="' + q.id + '">—</td></tr>').join('')
    + '</tbody></table>' + riskTextArea('Uso previsto y fundamento', 'context', input.context || '')
    + renderRiskScope(equipment, kind, editable, true, source) + '</fieldset><aside class="risk-result" id="riskLiveResult" aria-live="polite"></aside></div>'
    + '<details class="risk-history"><summary>Historial de ' + Risk.kinds[kind].label.toLowerCase() + ' · ' + history.length + ' registros conservados</summary>' + (history.length ? history.map((item) => riskHistoryRow(item, editable)).join('') : emptyState('Sin revisiones registradas.')) + '</details>'
    + '</div><div class="modal-footer"><span id="riskDraftStatus" role="status"></span><button class="action-button secondary" type="button" data-action="close-modal">Cerrar</button>'
    + (editable ? '<button class="action-button secondary" type="submit">' + icon('save') + ' Guardar borrador</button><button class="action-button" type="button" data-action="risk-submit-draft">Enviar a aprobación</button>' : '') + '</div></form>');
  const form = $('#modalRoot [data-risk-form]');
  updateRiskMatrix(form);
  form.dataset.baseline = riskFormSignature(form);
}

function riskFormSignature(form) {
  return JSON.stringify([...new FormData(form).entries()]);
}

function updateRiskMatrix(form) {
  const kind = form.dataset.kind;
  const input = readRiskInput(form, kind);
  const result = Risk.calculate(kind, input);
  const index = Object.keys(Risk.kinds).indexOf(kind);
  Risk.questions.forEach((q) => {
    const cell = form.querySelector('[data-risk-points="' + q.id + '"]');
    const value = input.answers[q.id];
    cell.textContent = value >= 1 && value <= 5 ? (value - 1) * q.weights[index] + ' / ' + 4 * q.weights[index] : '—';
  });
  $('#riskLiveResult').innerHTML = riskResultHtml(kind, input) + riskFrequencyBands(kind, result.band);
  const submit = form.querySelector('[data-action="risk-submit-draft"]');
  if (submit) { submit.disabled = !result.approvable; submit.title = result.approvable ? 'Enviar solamente esta disciplina' : 'Completa los pendientes indicados en el resultado'; }
}

async function saveRiskAssessment(form, submit = false) {
  if (!canEditData() || riskSaveBusy || state.riskError) return;
  const kind = form.dataset.kind;
  const input = { ...readRiskInput(form, kind), matrixVersion: 'HG-MATRIX-1' };
  if (submit && !Risk.calculate(kind, input).approvable) return showToast('Completa los pendientes antes de enviar. Puedes guardar el borrador.');
  riskSaveBusy = true;
  const buttons = [...form.querySelectorAll('.modal-footer button')]; buttons.forEach((button) => { button.disabled = true; });
  try {
    const response = requireSupabaseResponse(await supabaseClient.rpc('save_equipment_risk_draft', {
      p_equipment_id: form.dataset.equipment, p_kind: kind, p_input: input,
      p_plan_type: form.elements[kind + '_plan_type'].value || Risk.kinds[kind].service,
      p_expected_revision: Number(form.dataset.revision)
    }));
    const draft = Array.isArray(response) ? response[0] : response;
    form.dataset.revision = draft.revision;
    if (submit) requireSupabaseResponse(await supabaseClient.rpc('submit_equipment_risk_draft', { p_equipment_id: form.dataset.equipment, p_kind: kind, p_revision: draft.revision }));
    await refreshRemoteState();
    openRiskAssessment(form.dataset.equipment, kind);
    $('#riskDraftStatus').textContent = submit ? 'Propuesta enviada. Aprobación vigente sin cambios.' : 'Borrador guardado. Sin crear registros históricos.';
  } catch (error) { showToast(error.message || 'No se pudo guardar el borrador.'); }
  finally { riskSaveBusy = false; buttons.forEach((button) => { button.disabled = false; }); }
}
function openRiskReview(id) {
  if (!canEditData()) return;
  const assessment = (state.riskAssessments || []).find((item) => item.id === id);
  if (!assessment || assessment.status !== 'submitted') return;
  if (assessment.kind === 'verification' && assessment.policy_version === 'HG-RISK-1') return showToast('Crea una nueva revisión de verificación.');
  const result = Risk.calculate(assessment.kind, assessment.input, assessment.policy_version);
  if (!result.approvable) return showToast(result.blockers?.[0] || 'Falta completar la evidencia.');
  const equipment = getEquipment(assessment.equipment_id);
  const plan = riskPlan(equipment, assessment.kind, assessment);
  const execution = plan?.lastDone && parseLocalDate(plan.lastDone);
  const suggested = result.mode === 'periodic' && execution ? dateInputValue(advancePlanDate(execution,
    { frequencyDays: result.unit === 'days' ? result.value : null, frequencyMonths: result.value })) : '';
  const initialDue = suggested && (!plan?.nextDue || suggested < plan.nextDue) ? suggested : plan?.nextDue || '';
  openModal('<form class="modal small" role="dialog" aria-modal="true" aria-label="Aprobar frecuencia" data-risk-review data-id="' + id + '"><div class="modal-header"><h2>Aprobar frecuencia</h2><button class="icon-button secondary" type="button" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body"><p><strong>' + escapeHtml(equipment.assetTag + ' · ' + Risk.kinds[assessment.kind].label) + '</strong></p><p>Recomendación: ' + escapeHtml(result.label) + ' · ' + result.score + '/100</p>'
    + (result.beforeEachUse ? '<div class="risk-notice">Verificación antes de cada uso obligatoria, aunque no se programe un control adicional.</div>' : '')
    + (assessment.policy_version === 'HG-RISK-3' ? riskSelect('Frecuencia aprobada', 'value', [[30,'Mensual (30 días)'],[7,'Semanal'],[1,'Diaria']].filter(([n]) => n <= result.value), result.value) : result.mode === 'periodic' ? field('Intervalo aprobado (' + (result.unit === 'days' ? 'días' : 'meses') + ')', 'value', result.value, 'number', true) : '<input type="hidden" name="value" value="" />')
    + '<div class="control"><label for="risk-decision">Fundamento de la decisión</label><textarea name="reason" id="risk-decision" required></textarea></div>'
    + field('Revisar evaluación a más tardar', 'review_due', dateInputValue(addMonthsPreservingDay(todayDate(), 12)), 'date', true)
    + '<label class="risk-check"><input type="checkbox" name="apply" /> Aplicar al plan maestro en esta aprobación</label>'
    + (result.mode === 'periodic' ? field('Próximo vencimiento (si se aplica un servicio periódico)', 'next_due', initialDue, 'date') : '')
    + '<div class="risk-notice">Aplicar conserva los eventos históricos. Una exención suspende la regla anterior, sin borrarla. Las tareas planificadas existentes no se reprograman automáticamente.</div></div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="close-modal">Cancelar</button><button class="action-button" type="submit">' + icon('check') + ' Aprobar</button></div></form>');
}

async function saveRiskReview(form) {
  if (!canEditData() || riskSaveBusy) return;
  const data = Object.fromEntries(new FormData(form));
  const item = state.riskAssessments.find((row) => row.id === form.dataset.id);
  if (!item) return;
  const result = Risk.calculate(item.kind, item.input, item.policy_version);
  if (!result.approvable) return showToast('La evaluación no está lista para aprobar.');
  if (data.apply && result.mode === 'periodic' && !data.next_due) return showToast('Indica el próximo vencimiento.');
  if (data.apply && !confirm('¿Aprobar y aplicar esta frecuencia al plan maestro? Se conservará el historial. Las tareas ya agendadas mantienen sus fechas.')) return;
  riskSaveBusy = true;
  form.querySelector('[type="submit"]').disabled = true;
  try {
    requireSupabaseResponse(await supabaseClient.rpc('approve_equipment_risk', { p_id: item.id, p_value: result.mode === 'periodic' ? Number(data.value) : null, p_reason: data.reason.trim(), p_review_due: data.review_due, p_apply: Boolean(data.apply), p_next_due: data.next_due || null }));
    await refreshRemoteState();
    closeModal();
    openRiskAssessment(item.equipment_id, item.kind);
    showToast(data.apply ? 'Frecuencia aprobada y aplicada al plan maestro.' : 'Frecuencia aprobada. Plan vigente sin cambios.');
  } catch (error) { showToast(error.message || 'No se pudo aprobar la evaluación.'); }
  finally { riskSaveBusy = false; form.querySelector('[type="submit"]').disabled = false; }
}

function openRiskMethod() {
  const rows = Object.entries(Risk.kinds).map(([kind, config]) => '<tr><th>' + config.label + '</th>' + config.bands.map((value) =>
    '<td>' + (kind === 'verification' ? '' : Risk.intervalLabel(value, config.unit)) + '</td>').join('') + '</tr>').join('');
  openModal('<div class="modal risk-method" role="dialog" aria-modal="true" aria-label="Metodología"><div class="modal-header"><h2>Cuatro matrices independientes</h2><button class="icon-button secondary" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body">'
    + '<p><strong>HG-RISK-2 · Verificación HG-RISK-3</strong></p><p>Cada disciplina aplica sus propios criterios, pesos y evidencia técnica. Las aprobaciones históricas no cambian al guardar borradores nuevos.</p>'
    + '<div class="risk-notice">Verificación: mensual (30 días), semanal o diaria. No se impone control antes de cada uso. Una elección menos estricta que la sugerencia requiere fundamento técnico; los requisitos obligatorios prevalecen.</div>'
    + '<p>Riesgo = 100 × Σ((nivel − 1) × peso) / Σ(4 × peso). Cortes: 25, 50 y 75. Los intervalos son una propuesta interna; prevalecen fabricante, método y requisitos documentados.</p>'
    + '<div class="table-wrap"><table><thead><tr><th>Disciplina</th><th>0–24</th><th>25–49</th><th>50–74</th><th>75–100</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + riskFrequencyBands('verification')
    + '<p>Sin dos ciclos conformes documentados no se propone superar 12 meses para las demás disciplinas. Ampliar un intervalo vigente exige evidencia de estabilidad. No aplica exige fundamento y no está permitido para verificación. Los registros HG-RISK-1 permanecen como historial.</p>'
    + '<h3>Referencias técnicas</h3><ul>' + Risk.sourceLinks.map((source) => '<li><a target="_blank" rel="noopener noreferrer" href="' + source.url + '">' + source.label + '</a></li>').join('') + '</ul></div></div>');
}
function exportRiskCsv() {
  const rows = riskFilteredEquipments().flatMap((equipment) => Object.entries(Risk.kinds).map(([kind, config]) => {
    const item = latestRisk(equipment.id, kind);
    const result = item && Risk.calculate(kind, item.input, item.policy_version);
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
  if (action === 'risk-matrix-tab') {
    const form = button.closest('[data-risk-form]');
    if (button.dataset.kind === form.dataset.kind) return;
    if (riskFormSignature(form) !== form.dataset.baseline && !confirm('Hay cambios sin guardar. ¿Cambiar de matriz y descartarlos?')) return;
    openRiskAssessment(form.dataset.equipment, button.dataset.kind);
  }
  if (action === 'risk-submit-draft') {
    if (confirm('¿Enviar esta disciplina a aprobación? No se cambiarán las frecuencias vigentes.')) saveRiskAssessment(button.closest('form'), true);
  }
  if (action === 'risk-print') window.print();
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
  if (form) {
    if (event.target.matches('select')) {
      const description = event.target.closest('.control')?.querySelector('.risk-selected-description');
      if (description) description.textContent = event.target.value ? event.target.selectedOptions[0]?.textContent || '' : '';
    }
    updateRiskMatrix(form);
    const status = $('#riskDraftStatus');
    if (status) status.textContent = 'Cambios sin guardar';
  }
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

document.addEventListener('click', (event) => {
  const form = $('#modalRoot [data-risk-form]');
  if (!form || riskSaveBusy || riskFormSignature(form) === form.dataset.baseline) return;
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!['close-modal','risk-review','risk-history-detail'].includes(action) && event.target.id !== 'modalRoot') return;
  if (!confirm('Hay cambios sin guardar. ¿Descartarlos?')) { event.preventDefault(); event.stopImmediatePropagation(); }
}, true);

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const form = $('#modalRoot [data-risk-form]');
  if (form && riskFormSignature(form) !== form.dataset.baseline && !confirm('Hay cambios sin guardar. ¿Descartarlos?')) {
    event.preventDefault(); event.stopImmediatePropagation();
  }
}, true);

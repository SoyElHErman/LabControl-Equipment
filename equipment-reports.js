/* Reports use private storage. Uploading adds evidence, never rewrites service history. */
const EQUIPMENT_REPORTS_BUCKET = 'equipment-reports';

function preventiveFrequencyMarkup(equipment) {
  if (hasMaintenanceExemption(equipment)) return '<span class="badge info">No requiere mantenimiento</span>';
  const plans = (equipment.plans || []).filter((plan) => isMaintenanceService(plan.type));
  return plans.length ? plans.map((plan) => '<span class="badge neutral">' + escapeHtml(planFrequencyLabel(plan)) + '</span>').join(' ') : '<span class="row-sub">Sin definir</span>';
}

async function loadEquipmentReports() {
  try {
    const rows = [];
    for (let start = 0; ; start += 1000) {
      const batch = requireSupabaseResponse(await supabaseClient.from('equipment_reports').select('*').order('report_date', { ascending: false }).order('created_at', { ascending: false }).order('id').range(start, start + 999));
      rows.push(...batch);
      if (batch.length < 1000) break;
    }
    return { rows, error: '' };
  } catch (error) { return { rows: [], error: 'No se pudieron cargar los reportes. ' + error.message }; }
}

function equipmentLatestReportMarkup(equipmentId) {
  if (state.reportsError) return '<span class="row-sub">Reportes no disponibles</span>';
  const report = (state.equipmentReports || []).find((row) => row.equipment_id === equipmentId);
  return report ? '<button class="action-button compact secondary" type="button" data-action="open-equipment-report" data-id="' + report.id + '" title="' + escapeHtml(report.file_name) + '">' + icon('file') + ' Ver reporte</button><small class="row-sub">' + formatDate(report.report_date) + ' · ' + escapeHtml(report.service_type) + '</small>' : '<span class="row-sub">Sin reporte adjunto</span>';
}

function renderEquipmentReports(equipment) {
  const reports = (state.equipmentReports || []).filter((row) => row.equipment_id === equipment.id);
  const row = (report) => '<div class="plan-item"><div><strong>' + escapeHtml(report.service_type) + '</strong><span class="row-sub">' + formatDate(report.report_date) + ' · ' + escapeHtml(report.file_name) + '</span>' + (report.notes ? '<p>' + escapeHtml(report.notes) + '</p>' : '') + '</div><button class="action-button compact secondary" type="button" data-action="open-equipment-report" data-id="' + report.id + '">' + icon('file') + ' Abrir</button></div>';
  return '<section class="equipment-reports-section"><div class="section-title"><h2>' + icon('file') + ' Reportes de servicio</h2>'
    + (canEditData() ? '<button class="action-button compact secondary" type="button" data-action="attach-equipment-report" data-id="' + escapeHtml(equipment.id) + '">' + icon('plus') + ' Adjuntar reporte</button>' : '') + '</div>'
    + (state.reportsError ? '<p role="alert">' + escapeHtml(state.reportsError) + '</p>' : reports.length ? row(reports[0]) : emptyState('Sin reportes adjuntos.'))
    + (reports.length > 1 ? '<details><summary>Reportes anteriores · ' + (reports.length - 1) + '</summary>' + reports.slice(1).map(row).join('') + '</details>' : '') + '</section>';
}

function openEquipmentReportUpload(equipmentId) {
  if (!canEditData()) return;
  const equipment = getEquipment(equipmentId);
  if (!equipment) return;
  openModal('<form class="modal small" data-equipment-report-form data-id="' + escapeHtml(equipmentId) + '" role="dialog" aria-modal="true" aria-label="Adjuntar reporte"><div class="modal-header"><h2>Adjuntar reporte</h2><button type="button" class="icon-button secondary" data-action="close-modal" title="Cerrar">' + icon('x') + '</button></div><div class="modal-body"><p>' + escapeHtml(equipment.assetTag + ' · ' + equipment.name) + '</p>'
    + '<div class="control"><label for="reportType">Tipo de reporte</label><select id="reportType" name="service_type"><option>Mantenimiento</option><option>Calibración</option><option>Mantenimiento y calibración</option></select></div>'
    + field('Fecha del reporte', 'report_date', dateInputValue(), 'date', true)
    + '<div class="control"><label for="reportFile">Reporte (PDF, JPG o PNG; máximo 20 MB)</label><input id="reportFile" name="report_file" type="file" accept="application/pdf,image/jpeg,image/png" required /></div>'
    + '<div class="control"><label for="reportNotes">Referencia / observaciones</label><textarea id="reportNotes" name="notes" maxlength="4000"></textarea></div><p id="reportUploadStatus" role="status"></p></div><div class="modal-footer"><button class="action-button secondary" type="button" data-action="report-back" data-id="' + escapeHtml(equipmentId) + '">Volver</button><button class="action-button" type="submit">' + icon('save') + ' Guardar reporte</button></div></form>');
}

async function validateEquipmentReport(file) {
  if (!(file instanceof File) || !file.size || file.size > 20 * 1024 * 1024) throw new Error('Selecciona un reporte de hasta 20 MB.');
  const bytes = new Uint8Array(await file.slice(0,8).arrayBuffer());
  if (bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70 && bytes[4] === 45) return { extension: 'pdf', mime: 'application/pdf' };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { extension: 'jpg', mime: 'image/jpeg' };
  if ([137,80,78,71,13,10,26,10].every((b,i) => bytes[i] === b)) return { extension: 'png', mime: 'image/png' };
  throw new Error('El archivo debe ser un PDF, JPG o PNG válido.');
}

async function saveEquipmentReport(form) {
  if (!canEditData() || form.dataset.busy) return;
  const data = new FormData(form); const file = data.get('report_file');
  let uploadedPath = ''; let registered = false;
  const button = form.querySelector('[type="submit"]');
  form.dataset.busy = 'true'; button.disabled = true;
  try {
    if (!remoteMode) throw new Error('Adjuntar reportes requiere conexión con Supabase.');
    const format = await validateEquipmentReport(file);
    $('#reportUploadStatus').textContent = 'Subiendo reporte…';
    const path = form.dataset.id + '/' + crypto.randomUUID() + '.' + format.extension;
    requireSupabaseResponse(await supabaseClient.storage.from(EQUIPMENT_REPORTS_BUCKET).upload(path, file, { contentType: format.mime, upsert: false }));
    uploadedPath = path;
    requireSupabaseResponse(await supabaseClient.from('equipment_reports').insert({ equipment_id: form.dataset.id, service_type: data.get('service_type'), report_date: data.get('report_date'), file_name: file.name.slice(0,255), storage_path: path, mime_type: format.mime, byte_size: file.size, notes: String(data.get('notes') || '').trim(), created_by: authSession.user.id }));
    registered = true;
    await refreshRemoteState(); openEquipmentDetailModal(form.dataset.id); showToast('Reporte adjuntado. Se conservaron los anteriores.');
  } catch (error) {
    if (uploadedPath && !registered) await supabaseClient.storage.from(EQUIPMENT_REPORTS_BUCKET).remove([uploadedPath]);
    const status = $('#reportUploadStatus'); if (status) status.textContent = registered ? 'El reporte quedó guardado; vuelve a abrir la ficha para actualizarla.' : error.message;
  } finally { delete form.dataset.busy; button.disabled = false; }
}

async function openEquipmentReport(reportId) {
  const report = (state.equipmentReports || []).find((row) => row.id === reportId);
  if (!report) return;
  const popup = window.open('about:blank', '_blank');
  if (!popup) return showToast('Permite abrir una pestaña para visualizar el reporte.');
  popup.opener = null;
  try {
    const response = requireSupabaseResponse(await supabaseClient.storage.from(EQUIPMENT_REPORTS_BUCKET).createSignedUrl(report.storage_path, 300));
    const url = new URL(response.signedUrl);
    if (url.protocol !== 'https:' || url.origin !== new URL(SUPABASE_URL).origin) throw new Error('No se pudo validar el enlace del reporte.');
    popup.location.replace(url.href);
  } catch (error) { popup.close(); showToast(error.message || 'No se pudo abrir el reporte.'); }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]'); if (!button) return;
  if (button.dataset.action === 'attach-equipment-report') openEquipmentReportUpload(button.dataset.id);
  if (button.dataset.action === 'open-equipment-report') openEquipmentReport(button.dataset.id);
  if (button.dataset.action === 'report-back') openEquipmentDetailModal(button.dataset.id);
});
document.addEventListener('submit', (event) => {
  if (event.target.matches('[data-equipment-report-form]')) { event.preventDefault(); saveEquipmentReport(event.target); }
});

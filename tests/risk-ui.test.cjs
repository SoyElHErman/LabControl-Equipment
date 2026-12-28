const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'test-artifacts');

function browserFixture({ role = 'editor', count = 2, riskError = false } = {}) {
  const profile = { id: '11111111-1111-4111-8111-111111111111', name: 'Usuario de prueba', email: 'fixture@example.invalid', access_level: role, is_active: true };
  const tables = { profiles: [profile], app_user_invites: [], equipment_type_catalog: [{ name: 'HPLC' }], event_type_catalog: [], labcontrol_budgets: [], equipment_events: [], equipment_reports: [], equipment_risk_assessments: [], equipment_risk_drafts: [],
    equipments: Array.from({ length: count }, (_, i) => ({ id: 'fixture-' + i, asset_tag: 'LAB-' + i, name: 'Equipo cromatografico de prueba ' + i, type: 'HPLC', location: 'Quimica', owner_name: profile.name, manufacturer: 'Fabricante', provider: 'Proveedor', serial: 'SER-' + i, model: 'Muestra', status: 'Operativo', criticality: 'Alta', acquisition_date: '2020-01-01', commercial_value: 12000000 })),
    service_plans: Array.from({ length: count }, (_, i) => ({ equipment_id: 'fixture-' + i, service_type: 'Calibración/Mantención', frequency_months: 12, next_due: '2027-01-10', last_done: '2026-01-10', cost: 400000, is_suspended: false, provider: 'Proveedor' })) };
  if (role !== 'admin') tables.profiles.push({ ...profile, id: '22222222-2222-4222-8222-222222222222', access_level: 'admin' });
  window.__riskFixture = tables;
  window.supabase = { createClient() { return {
    auth: { async getSession() { return { data: { session: { user: { id: profile.id } } } }; }, onAuthStateChange() {}, async signOut() {} },
    from(table) {
      const filters = []; let range; let single = false;
      const query = { select() { return query; }, insert(payload) { tables[table].unshift({ ...payload, id: crypto.randomUUID(), created_at: new Date().toISOString() }); return query; }, order() { return query; }, eq(key, value) { filters.push((row) => row[key] === value); return query; }, neq(key, value) { filters.push((row) => row[key] !== value); return query; }, range(a, b) { range = [a,b]; return query; }, maybeSingle() { single = true; return query; },
        then(resolve) {
          if (riskError && table === 'equipment_risk_assessments') return Promise.resolve({ error: { message: 'Fixture unavailable' } }).then(resolve);
          let rows = (tables[table] || []).filter((row) => filters.every((filter) => filter(row)));
          if (range) rows = rows.slice(range[0], range[1] + 1);
          return Promise.resolve({ data: single ? rows[0] : rows, error: null }).then(resolve);
        }
      }; return query;
    },
    async rpc(name, p) {
      if (role === 'viewer') return { error: { message: 'Acceso denegado' } };
      if (name === 'save_equipment_risk_draft') {
        let d = tables.equipment_risk_drafts.find((r) => r.equipment_id === p.p_equipment_id && r.kind === p.p_kind);
        if ((d?.revision || 0) !== p.p_expected_revision) return { error: { message: 'Otro usuario actualizo este borrador' } };
        if (!d) { d = { equipment_id: p.p_equipment_id, kind: p.p_kind, revision: 0 }; tables.equipment_risk_drafts.push(d); }
        if (JSON.stringify(d.input) !== JSON.stringify(p.p_input) || d.plan_type !== p.p_plan_type) Object.assign(d, { input: p.p_input, plan_type: p.p_plan_type, revision: d.revision + 1, updated_at: new Date().toISOString(), updated_by: profile.id });
        return { data: { ...d }, error: null };
      }
      if (name === 'submit_equipment_risk_draft') {
        const d = tables.equipment_risk_drafts.find((r) => r.equipment_id === p.p_equipment_id && r.kind === p.p_kind);
        if (d.submitted_revision === d.revision) return { data: d.submitted_id, error: null };
        const result = window.LabRisk.calculate(d.kind, d.input);
        if (!result.approvable) return { error: { message: 'Falta evidencia' } };
        const row = { id: crypto.randomUUID(), equipment_id: d.equipment_id, kind: d.kind, input: d.input, result, policy_version: d.input.verificationPolicy === 'calendar-v3' ? 'HG-RISK-3' : window.LabRisk.version, plan_type: d.plan_type, status: 'submitted', created_by: profile.id, created_at: new Date().toISOString() };
        tables.equipment_risk_assessments.unshift(row); d.submitted_id = row.id; d.submitted_revision = d.revision;
        return { data: row.id, error: null };
      }
      if (name === 'approve_equipment_risk') {
        const row = tables.equipment_risk_assessments.find((r) => r.id === p.p_id);
        Object.assign(row, { status: 'approved', approved_by: profile.id, approved_at: new Date().toISOString(), review_due: p.p_review_due, decision: { value: p.p_value, unit: row.result.unit, mode: row.result.mode, reason: p.p_reason, beforeEachUse: row.kind === 'verification' } });
        return { data: row.id, error: null };
      }
      throw new Error('Unexpected RPC: ' + name);
    }, storage: { from(bucket) { return { async upload(path) { return { data: { path }, error: null }; }, async remove() { return { data: [], error: null }; }, async createSignedUrl(path) { return { data: { signedUrl: window.LABCONTROL_CONFIG.supabaseUrl + '/storage/v1/object/sign/' + bucket + '/' + path + '?token=fixture' }, error: null }; } }; } }
  }; } };
}

test('Independent matrices, editable drafts, current approval and responsive evidence', { timeout: 180000 }, async () => {
  fs.mkdirSync(artifacts, { recursive: true });
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.join(root, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  async function open(fixture = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.route('https://cdn.jsdelivr.net/**', (route) => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await context.addInitScript(browserFixture, fixture);
    const page = await context.newPage(); page.on('dialog', (dialog) => dialog.accept());
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.locator('.nav-item[data-view="evaluaciones"]').click(); await page.locator('#riskTableBody').waitFor();
    return { context, page };
  }
  try {
    const { context, page } = await open();
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    await page.locator('#riskSearch').fill('LAB-0'); assert.equal(await page.locator('#riskTableBody tr').count(), 1); await page.locator('#riskSearch').fill('');
    await page.locator('#riskTableBody [data-kind="maintenance"]').first().click();
    assert.equal(await page.locator('.risk-matrix tbody tr').count(), 9); assert.equal(await page.locator('.risk-scope').count(), 1); assert.equal(await page.locator('.risk-bands tbody tr').count(), 4);
    // Partial saves update a draft only; no immutable history entry is created.
    await page.locator('[name="use"]').selectOption('2'); await page.locator('[data-risk-form] [type="submit"]').click();
    await page.locator('#riskDraftStatus').getByText('Borrador guardado', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_assessments.length), 0); assert.equal(await page.locator('[name="use"]').inputValue(), '2');
    for (const name of ['redundancy','impact','wear','history','detection','environment','tolerance','changes']) await page.locator('[name="' + name + '"]').selectOption(name === 'history' ? '2' : '3');
    await page.locator('[name="context"]').fill('Uso y servicio documentados en procedimiento del laboratorio.'); await page.locator('[name="maintenance_requirement"]').selectOption('none');
    for (const width of [1440,1024,768,390,320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('.risk-modal .modal-body').evaluate((body) => { body.scrollTop = 0; });
      const geometry = await page.locator('.risk-modal').evaluate((modal) => {
        const body = modal.querySelector('.modal-body'); const header = modal.querySelector('.modal-header').getBoundingClientRect(); const footer = modal.querySelector('.modal-footer').getBoundingClientRect(); const rect = body.getBoundingClientRect();
        return { fits: modal.scrollWidth <= modal.clientWidth + 1 && body.scrollWidth <= body.clientWidth + 1, noOverlap: rect.top >= header.bottom - 1 && rect.bottom <= footer.top + 1 };
      });
      assert.ok(geometry.fits, 'Overflow at ' + width); assert.ok(geometry.noOverlap, 'Overlapping chrome at ' + width);
      await page.screenshot({ path: path.join(artifacts, 'independent-matrix-' + width + '.png') });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    for (let i = 0; i < 2; i++) { await page.locator('[data-risk-form] [type="submit"]').click(); await page.locator('#riskDraftStatus').getByText('Borrador guardado', { exact: false }).waitFor(); }
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_drafts.length), 1); assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_assessments.length), 0);
    await page.locator('[data-action="risk-submit-draft"]').click(); await page.getByRole('button', { name: 'Revisar propuesta enviada' }).waitFor();
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_assessments.length), 1);
    await page.locator('[data-action="risk-submit-draft"]').click(); await page.locator('#riskDraftStatus').getByText('Propuesta enviada', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_assessments.length), 1);
    await page.getByRole('button', { name: 'Revisar propuesta enviada' }).click(); await page.locator('[name="reason"]').fill('Se aprueba esta frecuencia con evidencia documentada.'); await page.locator('[data-risk-review] [type="submit"]').click();
    await page.locator('.risk-approved-grid').getByText('Aprobada · no aplicada', { exact: false }).waitFor();
    const approval = await page.locator('.risk-approved-grid > div').first().innerText();
    await page.locator('[name="use"]').selectOption('5'); await page.locator('[data-action="risk-submit-draft"]').click(); await page.getByRole('button', { name: 'Revisar propuesta enviada' }).waitFor();
    assert.equal(await page.locator('.risk-approved-grid > div').first().innerText(), approval);
    await page.locator('[data-action="risk-matrix-tab"][data-kind="calibration"]').click(); assert.equal(await page.locator('[name="use"]').inputValue(), '');
    await page.getByText('¿Qué deriva metrológica presenta el sistema de medición?', { exact: true }).first().waitFor();
    await page.locator('[data-action="risk-matrix-tab"][data-kind="maintenance"]').click(); assert.equal(await page.locator('[name="use"]').inputValue(), '5');
    assert.equal(await page.locator('.risk-history-row').count(), 2); assert.equal(await page.locator('.risk-history').getAttribute('open'), null);
    await page.locator('.risk-approved-grid [data-action="risk-history-detail"]').first().click();
    for (const width of [1440,768,390,320]) {
      await page.setViewportSize({ width, height: 900 }); assert.ok(await page.locator('.risk-method .modal-body').evaluate((body) => body.scrollWidth <= body.clientWidth + 1));
      await page.screenshot({ path: path.join(artifacts, 'independent-evidence-' + width + '.png') });
    }
    await page.emulateMedia({ media: 'print' }); await page.pdf({ path: path.join(artifacts, 'assessment-evidence.pdf'), format: 'A4', printBackground: true }); await page.emulateMedia({ media: 'screen' });
    await page.locator('[data-action="risk-history-back"]').click(); await page.locator('#modalRoot [data-action="close-modal"]').first().click();
    // Calendar verification is independent of the historical pre-use rule.
    await page.evaluate(() => openRiskAssessment('fixture-0','verification'));
    for (const name of ['use','redundancy','impact','wear','history','detection','environment','tolerance','changes']) await page.locator('[name="' + name + '"]').selectOption(name === 'history' ? '2' : '1');
    await page.locator('[name="verification_verificationFrequency"]').selectOption('30');
    await page.locator('[name="verification_requirement"]').selectOption('none');
    await page.locator('[name="context"]').fill('Verificacion mensual documentada para este uso.');
    assert.match(await page.locator('#riskLiveResult').innerText(), /Mensual/);
    assert.doesNotMatch(await page.locator('#riskLiveResult').innerText(), /obligatorio.*antes de cada uso/i);
    for (const width of [1440,390,320]) {
      await page.setViewportSize({width,height:900});
      await page.locator('.risk-modal .modal-body').evaluate((body) => { body.scrollTop=body.scrollHeight; });
      assert.ok(await page.locator('.risk-modal .modal-body').evaluate((body) => body.scrollWidth<=body.clientWidth+1));
      await page.screenshot({path:path.join(artifacts,'calendar-verification-'+width+'.png')});
    }
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('[data-action="risk-submit-draft"]').click(); await page.getByRole('button',{name:'Revisar propuesta enviada'}).waitFor();
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_assessments[0].policy_version), 'HG-RISK-3');
    await page.getByRole('button',{name:'Revisar propuesta enviada'}).click();
    assert.equal(await page.locator('[name="value"] option').count(), 4);
    await page.locator('#modalRoot [data-action="close-modal"]').first().click();
    // Report uploads do not save the equipment or rewrite its plan.
    await page.locator('.nav-item[data-view="equipos"]').click();
    await page.getByRole('button',{name:/Ordenar por Mantención preventiva/}).waitFor();
    const originalPlans = await page.evaluate(() => JSON.stringify(window.__riskFixture.service_plans));
    await page.locator('#equiposView [data-action="select-equipment"]').first().click();
    await page.locator('[data-action="attach-equipment-report"]').click();
    await page.locator('[name="report_file"]').setInputFiles({ name: 'reporte.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nfixture report') });
    await page.locator('[data-equipment-report-form] [type="submit"]').click();
    await page.locator('.equipment-reports-section [data-action="open-equipment-report"]').waitFor();
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_reports.length), 1);
    assert.equal(await page.evaluate(() => JSON.stringify(window.__riskFixture.service_plans)), originalPlans);
    await context.route('**/storage/v1/object/sign/equipment-reports/**', route => route.fulfill({contentType:'application/pdf',body:'%PDF-1.4\nfixture'}));
    const popupPromise=page.waitForEvent('popup');
    await page.locator('.equipment-reports-section [data-action="open-equipment-report"]').click();
    const popup=await popupPromise;
    await popup.waitForURL(/storage\/v1\/object\/sign\/equipment-reports\//); await popup.close();
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:1000});
      await page.locator('.equipment-reports-section').scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(artifacts,'equipment-reports-'+width+'.png')});
    }
    await page.evaluate(async () => {
      let rejected = false;
      try { await validateEquipmentReport(new File(['<html>invalid</html>'],'bad.pdf',{type:'application/pdf'})); } catch { rejected = true; }
      if (!rejected) throw new Error('Invalid report accepted');
    });
    await page.locator('#modalRoot [data-action="close-modal"]').first().click();
    for (const view of ['equipos','calendario','bitacora','costos','proveedores','usuarios','configuracion','dashboard']) { await page.locator('.nav-item[data-view="' + view + '"]').click(); await page.locator('#' + view + 'View.active-view').waitFor(); }
    await page.evaluate(async () => {
      const tables=window.__riskFixture;
      tables.equipments[1].status='Fuera de servicio';
      tables.equipments[1].provider='Proveedor retirado';
      tables.equipments[1].commercial_value=999999999;
      tables.service_plans[1].provider='Proveedor retirado';
      tables.equipment_events.push({id:'out-event',equipment_id:'fixture-1',event_date:'2026-12-01',event_type:'Mantenimiento proveedor',result:'Conforme',cost:999999,provider:'Proveedor retirado',notes:'Historial conservado'});
      await refreshRemoteState();
      const ctx=dashboardContext();
      if(ctx.equipments.length!==1 || ctx.equipments.some(e=>e.id==='fixture-1') || ctx.events.some(e=>e.id==='out-event') || dashboardMetrics(ctx).healthRows.some(r=>r.equipment.id==='fixture-1')) throw new Error('Retired equipment leaked into dashboard');
      if(getMetrics().totalValue!==12000000) throw new Error('Retired equipment value included');
      if(providerNames().includes('Proveedor retirado') || providerMetric('Proveedor retirado',2026).annualCost!==0) throw new Error('Retired provider costs included');
      if(dashboardFilterOptions().equipments.length!==1 || dashboardFilterOptions().statuses.includes('Fuera de servicio')) throw new Error('Retired equipment in dashboard options');
      if(!renderRiskOverview().includes('de 1 equipos')) throw new Error('Risk coverage denominator includes retired equipment');
      state.ui.dashboardFilters.status='Fuera de servicio'; state.ui.dashboardFilters.equipmentId='fixture-1';
      if(dashboardContext().equipments.length!==1) throw new Error('Stale retired filter not reset');
      renderDashboard();
    });
    assert.equal(await page.locator('#dashboardView [data-kpi-id="out"]').count(),0);
    await page.locator('.nav-item[data-view="equipos"]').click();
    assert.equal(await page.getByRole('button',{name:/Ordenar por Frecuencias de servicios/}).count(),0);
    assert.equal(await page.locator('#equiposView tr[data-equipment-id="fixture-1"]').count(),1);
    await page.getByRole('button',{name:/Ordenar por Mantención preventiva/}).waitFor();
    await page.evaluate(async () => {
      window.__riskFixture.equipments[0].status='Fuera de servicio'; await refreshRemoteState();
      if(dashboardContext().equipments.length!==0 || providerNames().length!==0 || getMetrics().totalValue!==0) throw new Error('All-retired dashboard is not empty');
      if(state.equipments.length!==2 || !state.events.some(e=>e.id==='out-event')) throw new Error('Retired inventory/history lost');
      renderDashboard(); renderCostos(); renderProveedores();
    });
    assert.deepEqual(errors, []); await context.close();
    // Operational dashboard uses the same filtered records and preserves the analytic workspace.
    const {context: dashboardContextTest, page: dashboardPage} = await open({count:12});
    const dashboardErrors=[]; dashboardPage.on('pageerror',error=>dashboardErrors.push(error.message));
    await dashboardPage.evaluate(async()=>{
      const tables=window.__riskFixture;
      const names=['HPLC Agilent 1260 Infinity','Mastersizer 3000','Espectrofotometro UV','Densitometro DMA 4500','Cromatografo ionico','Balanza analitica','Titulador automatico','Conductimetro','Refractometro','pH metro','Viscosimetro','Analizador de humedad'];
      const date=(days)=>dateInputValue(new Date(new Date().getFullYear(),new Date().getMonth(),new Date().getDate()+days));
      tables.equipments.forEach((e,i)=>Object.assign(e,{name:names[i],location:['Fisicoquimica','Microbiologia','Instrumental'][i%3],status:i===10?'Fuera de servicio':i===11?'Observación':i===2||i===3?'En mantenimiento':'Operativo',owner_name:i===4?'':'Responsable '+(i%3+1)}));
      tables.service_plans.forEach((p,i)=>Object.assign(p,{next_due:date([-40,-15,-2,0,2,7,14,35,49,62,80,90][i]),last_done:date(-350)}));
      tables.equipment_events.push({id:'planned-service',equipment_id:'fixture-4',event_date:date(1),event_type:'Calibración/Mantención',plan_type:'Calibración/Mantención',result:'Planificado',provider:'Proveedor',cost:0});
      tables.equipment_events.push({id:'real-service',equipment_id:'fixture-0',event_date:date(-20),event_type:'Calibración/Mantención',result:'Conforme',provider:'Proveedor',cost:450000});
      await refreshRemoteState(); state.ui.dashboardMode='operations'; setActiveView('dashboard');
    });
    await dashboardPage.locator('.command-center').waitFor();
    assert.equal(await dashboardPage.locator('.command-primary-kpis .kpi-card').count(),6);
    assert.equal(await dashboardPage.locator('.command-week').count(),13);
    assert.equal(await dashboardPage.locator('.command-priority').count(),4);
    await dashboardPage.locator('.command-primary-kpis [data-kpi-id="total"]').click();
    await dashboardPage.locator('#modalRoot [data-action="close-modal"]').first().click();
    for(const list of ['overdue','week','maintenance','evidence']) {
      await dashboardPage.locator('.command-priority[data-list="'+list+'"]').click();
      await dashboardPage.locator('.command-modal').waitFor();
      await dashboardPage.locator('#modalRoot [data-action="close-modal"]').first().click();
    }
    await dashboardPage.locator('.command-week').first().click();
    await dashboardPage.locator('.command-modal').waitFor();
    await dashboardPage.locator('.command-modal [data-action="maximize-modal"]').click();
    assert.equal(await dashboardPage.locator('.command-modal.is-maximized').count(),1);
    await dashboardPage.locator('.command-modal [data-action="minimize-modal"]').click();
    assert.equal(await dashboardPage.locator('.command-modal.is-minimized').count(),1);
    await dashboardPage.locator('.command-modal [data-action="maximize-modal"]').click();
    await dashboardPage.locator('#modalRoot [data-action="close-modal"]').first().click();
    await dashboardPage.locator('[data-command="mode"][data-mode="analytics"]').click();
    await dashboardPage.locator('#dashboardHealthSearch').waitFor();
    await dashboardPage.locator('[data-command="mode"][data-mode="operations"]').click();
    await dashboardPage.locator('[data-section="priorities"]').click();
    assert.equal(await dashboardPage.locator('.command-priority').count(),0);
    await dashboardPage.locator('[data-section="priorities"]').click();
    await dashboardPage.locator('[data-action="toggle-dashboard-filters"]').click();
    await dashboardPage.locator('#dashboardLocation').selectOption('Instrumental');
    assert.equal(await dashboardPage.evaluate(()=>commandCenterModel().active.length),3);
    for(const id of ['dashboardPeriod','dashboardCategory','dashboardType','dashboardStatus','dashboardCriticality','dashboardOwner','dashboardProvider','dashboardManufacturer','dashboardEquipment','dashboardAuthorization']) {
      const value=await dashboardPage.locator('#'+id+' option').last().getAttribute('value');
      await dashboardPage.locator('#'+id).selectOption(value);
      assert.equal(await dashboardPage.locator('.command-center').count(),1);
      await dashboardPage.locator('[data-action="reset-dashboard-filters"]').click();
    }
    await dashboardPage.locator('[data-action="reset-dashboard-filters"]').click();
    await dashboardPage.evaluate(()=>{state.ui.dashboardFiltersVisible=false;renderDashboard();});
    for(const width of [1920,1440,1024,768,390,320]) {
      await dashboardPage.setViewportSize({width,height:1080});
      assert.ok(await dashboardPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Dashboard page overflow '+width);
      const overflow=await dashboardPage.locator('.command-center').evaluate(root=>[...root.querySelectorAll('.command-priority,.kpi-card,.command-readiness,.command-planning,.command-queue-row')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>({class:e.className,width:e.clientWidth,scroll:e.scrollWidth,text:e.textContent.slice(0,80)})));
      assert.deepEqual(overflow,[],'Dashboard widget overflow '+width+' '+JSON.stringify(overflow));
      await dashboardPage.screenshot({path:path.join(artifacts,'operations-dashboard-'+width+'.png'),fullPage:true});
      if(width===390) {
        await dashboardPage.locator('.command-readiness').scrollIntoViewIfNeeded();
        await dashboardPage.screenshot({path:path.join(artifacts,'operations-capacity-mobile.png')});
        await dashboardPage.locator('.command-queue').scrollIntoViewIfNeeded();
        await dashboardPage.screenshot({path:path.join(artifacts,'operations-queue-mobile.png')});
        await dashboardPage.evaluate(()=>window.scrollTo(0,0));
      }
    }
    await dashboardPage.setViewportSize({width:1440,height:1000});
    const downloadPromise=dashboardPage.waitForEvent('download');
    await dashboardPage.locator('[data-action="export-dashboard-csv"]').click();
    const csvPath=await (await downloadPromise).path();
    const csv=fs.readFileSync(csvPath,'utf8');
    assert.match(csv,/Cola de trabajo/); assert.match(csv,/Evidencia pendiente/); assert.doesNotMatch(csv,/Viscosimetro/);
    await dashboardPage.emulateMedia({media:'print'});
    await dashboardPage.pdf({path:path.join(artifacts,'operations-dashboard.pdf'),format:'A4',printBackground:true});
    await dashboardPage.emulateMedia({media:'screen'});
    assert.deepEqual(dashboardErrors,[]); await dashboardContextTest.close();
    for (const fixture of [{ role: 'viewer' },{ role: 'admin' },{ count: 0 },{ count: 1005 },{ riskError: true }]) {
      const { context: ctx, page: p } = await open(fixture);
      if (fixture.count === 1005) { assert.equal(await p.locator('#riskTableBody tr').count(), 30); await p.locator('[data-step="1"]').click(); await p.getByText('Página 2 de 34', { exact: false }).waitFor(); }
      if (fixture.count === 0) assert.equal(await p.locator('#riskTableBody .empty-state').count(), 1);
      if (fixture.role || fixture.riskError) { await p.locator('#riskTableBody [data-kind="maintenance"]').first().click(); assert.equal(await p.locator('[data-risk-form] [type="submit"]').count(), fixture.role === 'admin' ? 1 : 0); }
      await p.evaluate(()=>{closeModal();setActiveView('dashboard');});
      await p.locator('.command-center').waitFor();
      if(fixture.count===0) assert.equal(await p.evaluate(()=>commandCenterModel().active.length),0);
      if(fixture.count===1005) assert.equal(await p.evaluate(()=>commandCenterModel().active.length),1005);
      if(fixture.riskError) assert.equal(await p.evaluate(()=>commandCenterModel().assessments),null);
      await ctx.close();
    }
  } finally { await browser.close(); await new Promise((resolve) => server.close(resolve)); }
});

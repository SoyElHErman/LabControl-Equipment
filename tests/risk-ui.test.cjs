const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'test-artifacts');

function browserFixture({ role = 'editor', count = 2, riskError = false }) {
  const profile = { id: '11111111-1111-4111-8111-111111111111', name: 'Usuario de prueba', email: 'fixture@example.invalid', access_level: role, is_active: true };
  const tables = { profiles: [profile], app_user_invites: [], equipment_type_catalog: [{ name: 'HPLC' }], event_type_catalog: [], labcontrol_budgets: [], equipment_events: [], equipment_risk_assessments: [],
    equipments: Array.from({ length: count }, (_, i) => ({ id: 'fixture-' + i, asset_tag: 'LAB-' + i, name: 'Equipo cromatográfico de prueba ' + i, type: 'HPLC', location: 'Química', owner_name: profile.name, manufacturer: 'Fabricante de prueba', provider: 'Proveedor de prueba', serial: 'SER-' + i, model: 'Muestra', status: 'Operativo', criticality: 'Alta', acquisition_date: '2020-01-01', commercial_value: 12000000 })),
    service_plans: Array.from({ length: count }, (_, i) => ({ equipment_id: 'fixture-' + i, service_type: 'Calibración/Mantención', frequency_months: 12, next_due: '2027-01-10', last_done: '2026-01-10', cost: 400000, is_suspended: false, provider: 'Proveedor de prueba' })) };
  if (role !== 'admin') tables.profiles.push({ ...profile, id: '22222222-2222-4222-8222-222222222222', name: 'Administrador de prueba', access_level: 'admin' });
  window.__riskFixture = tables;
  window.supabase = { createClient() {
    return { auth: { async getSession() { return { data: { session: { user: { id: profile.id } } } }; }, onAuthStateChange() {}, async signOut() {} },
      from(table) {
        const filters = []; let operation = 'select'; let payload; let one = false; let range;
        const query = {
          select() { return query; }, order() { return query; }, eq(key, value) { filters.push((row) => row[key] === value); return query; }, neq(key, value) { filters.push((row) => row[key] !== value); return query; },
          range(start, end) { range = [start, end]; return query; }, maybeSingle() { one = true; return query; }, insert(value) { operation = 'insert'; payload = value; return query; },
          update(value) { operation = 'update'; payload = value; return query; }, delete() { operation = 'delete'; return query; }, upsert(value) { operation = 'insert'; payload = value; return query; },
          then(resolve) {
            if (riskError && table === 'equipment_risk_assessments') return Promise.resolve({ error: { message: 'Fixture unavailable' }, data: null }).then(resolve);
            let rows = (tables[table] || []).filter((row) => filters.every((filter) => filter(row)));
            if (operation === 'insert') { const inserted = (Array.isArray(payload) ? payload : [payload]).map((row) => ({ ...row, id: row.id || crypto.randomUUID(), created_by: profile.id, created_at: new Date().toISOString(), status: 'submitted' })); tables[table].unshift(...inserted); rows = inserted; }
            if (operation === 'update') rows.forEach((row) => Object.assign(row, payload));
            if (range) rows = rows.slice(range[0], range[1] + 1);
            return Promise.resolve({ data: one ? rows[0] : rows, error: null }).then(resolve);
          }
        };
        return query;
      },
      async rpc(name, params) {
        if (name === 'submit_equipment_risk_batch') {
          const batch = crypto.randomUUID();
          const rows = params.p_disciplines.map((part) => ({ id: crypto.randomUUID(), equipment_id: params.p_equipment_id, kind: part.kind, input: { ...part.input, answers: params.p_answers, context: params.p_context }, result: window.LabRisk.calculate(part.kind, part.input), policy_version: window.LabRisk.version, plan_type: part.plan_type, batch_id: batch, status: 'submitted', created_by: profile.id, created_at: new Date().toISOString() }));
          tables.equipment_risk_assessments.unshift(...rows);
          return { data: batch, error: null };
        }
        const row = tables.equipment_risk_assessments.find((item) => item.id === params.p_id);
        row.status = 'approved'; row.review_due = params.p_review_due; row.approved_by = profile.id; row.approved_at = new Date().toISOString();
        row.decision = { value: params.p_value, unit: row.result.unit, mode: row.result.mode, reason: params.p_reason };
        return { data: row.id, error: null };
      }, storage: { from() { return {}; } }
    };
  } };
}

test('Risk workflow and responsive workspace preserve existing views', { timeout: 120000 }, async () => {
  fs.mkdirSync(artifacts, { recursive: true });
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://localhost').pathname === '/' ? '/index.html' : new URL(req.url, 'http://localhost').pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.route('https://cdn.jsdelivr.net/**', (route) => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await context.addInitScript(browserFixture, {});
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.locator('.kpi-card').first().waitFor();
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.screenshot({ path: path.join(artifacts, 'dashboard-' + width + '.png') });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Dashboard overflow at ' + width);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('.nav-item[data-view="evaluaciones"]').click();
    await page.locator('#riskSearch').fill('LAB-0');
    assert.equal(await page.locator('#riskSearch').inputValue(), 'LAB-0');
    assert.equal(await page.locator('#riskTableBody tr').count(), 1);
    await page.locator('#riskSearch').fill('');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.screenshot({ path: path.join(artifacts, 'assessments-' + width + '.png') });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Assessment overflow at ' + width);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#riskTableBody [data-kind="maintenance"]').first().click();
    for (const name of ['use','redundancy','impact','wear','history','detection','environment','tolerance','changes']) await page.locator('[data-risk-form] select[name="' + name + '"]').selectOption(name === 'history' ? '2' : '3');
    assert.equal(await page.locator('[data-risk-form] select[name="use"]').count(), 1);
    for (const kind of ['maintenance','verification','calibration','qualification']) {
      const details = page.locator('.risk-scope').filter({ has: page.locator('[name="' + kind + '_requirement"]') });
      await details.evaluate((element) => { element.open = true; });
      await page.locator('[name="' + kind + '_requirement"]').selectOption('none');
    }
    await page.locator('[name="context"]').fill('Evaluación funcional con información de uso documentada.');
    assert.equal(await page.locator('#riskLiveResult [data-risk-result]').count(), 4);
    await page.locator('#riskLiveResult').getByText('/100').first().waitFor();
    await page.locator('#riskLiveResult details').evaluateAll((elements) => elements.forEach((element) => { element.open = true; }));
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const geometry = await page.locator('.risk-modal').evaluate((modal) => {
        const body = modal.querySelector('.modal-body');
        const header = modal.querySelector('.modal-header').getBoundingClientRect();
        const footer = modal.querySelector('.modal-footer').getBoundingClientRect();
        const rect = body.getBoundingClientRect();
        return { width: modal.clientWidth, scrollWidth: modal.scrollWidth, bodyWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
          bodyTop: rect.top, bodyBottom: rect.bottom, headerBottom: header.bottom, footerTop: footer.top,
          tables: [...modal.querySelectorAll('.risk-score-table')].map((table) => ({ width: table.getBoundingClientRect().width, available: table.closest('.risk-result').getBoundingClientRect().width })),
          fixedHeaders: [...modal.querySelectorAll('.risk-score-table th')].some((cell) => getComputedStyle(cell).position === 'sticky') };
      });
      assert.ok(geometry.scrollWidth <= geometry.width + 1, 'Modal overflow with expanded breakdown at ' + width);
      assert.ok(geometry.bodyScrollWidth <= geometry.bodyWidth + 1, 'Body overflow with expanded breakdown at ' + width);
      assert.ok(geometry.bodyTop >= geometry.headerBottom - 1, 'Header overlaps content at ' + width);
      assert.ok(geometry.bodyBottom <= geometry.footerTop + 1, 'Footer overlaps content at ' + width);
      assert.ok(geometry.tables.every((table) => table.width <= table.available + 1), 'Breakdown escapes its column at ' + width);
      assert.equal(geometry.fixedHeaders, false, 'Breakdown headings should not overlay other text');
      await page.screenshot({ path: path.join(artifacts, 'expanded-assessment-' + width + '.png'), animations: 'disabled' });
    }
    await page.locator('#riskLiveResult details').evaluateAll((elements) => elements.forEach((element) => { element.open = false; }));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({ path: path.join(artifacts, 'assessment-form-desktop.png') });
    await page.setViewportSize({ width: 390, height: 1000 });
    await page.screenshot({ path: path.join(artifacts, 'assessment-form-mobile.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await page.locator('[data-risk-form] [type="submit"]').click();
    await page.getByRole('button', { name: 'Revisar / aprobar', exact: true }).first().waitFor();
    assert.equal(await page.evaluate(() => window.__riskFixture.equipment_risk_assessments.length), 4);
    await page.locator('.risk-feedback').waitFor();
    assert.equal(await page.locator('#toast.show').count(), 0);
    const feedbackFits = await page.locator('.risk-modal').evaluate((modal) => {
      const feedback = modal.querySelector('.risk-feedback').getBoundingClientRect();
      const button = modal.querySelector('[type="submit"]').getBoundingClientRect();
      return feedback.bottom <= button.top;
    });
    assert.ok(feedbackFits, 'Feedback covers the save button');
    await page.evaluate(async () => {
      const row = window.__riskFixture.equipment_risk_assessments[0];
      row.input.evidence = 'Evidencia completa que no comienza por el contexto. ' + 'Revisión técnica documentada. '.repeat(10);
      row.input.requirementRef = 'https://example.invalid/manual/' + 'referencia-sin-espacios-'.repeat(18);
      row.input.historyRef = 'Referencia del historial, certificados y controles. '.repeat(12);
      await refreshRemoteState();
      openRiskAssessment('fixture-0');
    });
    assert.match(await page.locator('[name="maintenance_evidence"]').inputValue(), /^Evidencia completa que no comienza/);
    assert.equal(await page.locator('[name="maintenance_evidence"]').evaluate((element) => element.tagName), 'TEXTAREA');
    await page.locator('[data-action="risk-history-detail"]').first().click();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const fits = await page.locator('.risk-method').evaluate((modal) => {
        const body = modal.querySelector('.modal-body');
        return body.scrollWidth <= body.clientWidth + 1 && modal.scrollWidth <= modal.clientWidth + 1;
      });
      assert.ok(fits, 'Long evidence overflows at ' + width);
      await page.screenshot({ path: path.join(artifacts, 'evidence-' + width + '.png'), animations: 'disabled' });
    }
    await page.locator('[data-action="risk-history-back"]').click();
    await page.getByRole('button', { name: 'Revisar / aprobar', exact: true }).first().click();
    await page.locator('[name="reason"]').fill('Se confirma el uso y se aprueba el intervalo propuesto.');
    await page.locator('[data-risk-review] [type="submit"]').click();
    await page.locator('.risk-history-row strong').filter({ hasText: 'Aprobada' }).waitFor();
    await page.locator('#modalRoot [data-action="close-modal"]').first().click();
    await page.evaluate(async () => {
      const base = window.__riskFixture.equipment_risk_assessments[0];
      for (const [kind, use] of [['maintenance', 1], ['calibration', 5]]) {
        window.__riskFixture.equipment_risk_assessments.unshift({ ...base, id: crypto.randomUUID(), equipment_id: 'fixture-1', kind, policy_version: 'HG-RISK-1', batch_id: null, status: 'submitted', input: { ...base.input, answers: { ...base.input.answers, use } } });
      }
      await refreshRemoteState();
    });
    await page.locator('#riskTableBody tr').nth(1).locator('[data-kind="maintenance"]').click();
    assert.equal(await page.locator('[data-risk-form] select[name="use"]').inputValue(), '');
    await page.getByText('Hay respuestas previas diferentes', { exact: false }).waitFor();
    await page.locator('#modalRoot [data-action="close-modal"]').first().click();
    for (const view of ['equipos','calendario','bitacora','costos','proveedores','usuarios','configuracion','dashboard']) {
      await page.locator('.nav-item[data-view="' + view + '"]').click();
      await page.locator('#' + view + 'View.active-view').waitFor();
    }
    assert.deepEqual(errors, []);
    await context.close();
    for (const fixture of [{ role: 'viewer' }, { count: 0 }, { count: 1005 }, { riskError: true }]) {
      const ctx = await browser.newContext();
      await ctx.route('https://cdn.jsdelivr.net/**', (route) => route.fulfill({ contentType: 'application/javascript', body: '' }));
      await ctx.addInitScript(browserFixture, fixture);
      const p = await ctx.newPage();
      await p.goto('http://127.0.0.1:' + server.address().port);
      await p.locator('.nav-item[data-view="evaluaciones"]').click();
      await p.locator('#riskTableBody').waitFor();
      if (fixture.count === 1005) { assert.equal(await p.locator('#riskTableBody tr').count(), 30); await p.locator('[data-step="1"]').click(); await p.getByText('Página 2 de 34', { exact: false }).waitFor(); }
      if (fixture.count === 0) assert.equal(await p.locator('#riskTableBody .empty-state').count(), 1);
      if (fixture.riskError || fixture.role === 'viewer') { await p.locator('#riskTableBody [data-kind="maintenance"]').first().click(); assert.equal(await p.locator('[data-risk-form] [type="submit"]').count(), 0); }
      await ctx.close();
    }
  } finally { await browser.close(); await new Promise((resolve) => server.close(resolve)); }
});

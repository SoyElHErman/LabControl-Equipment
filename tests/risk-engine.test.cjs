const { test } = require('node:test');
const assert = require('node:assert/strict');
const Risk = require('../risk-engine.js');
function input(level = 1) {
  return { answers: Object.fromEntries(Risk.questions.map((q) => [q.id, level])), applicable: 'yes', requirement: 'none', evidence: 'Uso y controles documentados', historyRef: 'Dos certificados conformes' };
}
test('No answers or incomplete evidence never produce an approvable assessment', () => {
  assert.equal(Risk.calculate('maintenance', {}).complete, false);
  assert.equal(Risk.calculate('maintenance', { ...input(), evidence: '' }).approvable, false);
  assert.equal(Risk.calculate('calibration', { ...input(), historyRef: '' }).approvable, false);
});
test('All disciplines normalize minimum and maximum scores transparently', () => {
  for (const kind of Object.keys(Risk.kinds)) {
    assert.equal(Risk.calculate(kind, input()).score, 0);
    assert.equal(Risk.calculate(kind, input(5)).score, 100);
  }
  assert.equal(Risk.calculate('maintenance', input()).value, 24);
  assert.equal(Risk.calculate('qualification', input()).value, 36);
  assert.equal(Risk.calculate('verification', input(5)).value, 1);
});
test('Backup status alone does not remove maintenance or calibration', () => {
  for (const kind of ['maintenance', 'calibration']) {
    const data = input(3); data.answers.redundancy = 1;
    assert.equal(Risk.calculate(kind, data).mode, 'periodic');
  }
});
test('Mandatory requirements cap the recommendation and require references', () => {
  const data = { ...input(), requirement: 'required', maxInterval: 6, requirementRef: 'Manual OEM' };
  assert.equal(Risk.calculate('maintenance', data).value, 6);
  assert.equal(Risk.calculate('maintenance', { ...data, requirementRef: '' }).approvable, false);
  assert.equal(Risk.calculate('maintenance', { ...data, maxInterval: 0.5 }).approvable, false);
  assert.equal(Risk.calculate('maintenance', { ...data, requirement: 'unknown' }).approvable, false);
});
test('Extensions are not suggested without two documented conforming cycles', () => {
  const data = input(); data.answers.history = 2;
  assert.equal(Risk.calculate('calibration', data).value, 12);
  data.answers.history = 4;
  assert.ok(Risk.calculate('maintenance', data).value <= 6);
});
test('No applicability requires low impact, suitable function and justification', () => {
  const data = { ...input(), applicable: 'no', exemptionEvidence: 'Equipo pasivo, sin piezas de desgaste; revisión OEM' };
  assert.equal(Risk.calculate('maintenance', data).approvable, true);
  assert.equal(Risk.calculate('calibration', { ...data, answers: { ...data.answers, tolerance: 4 } }).approvable, false);
  assert.equal(Risk.calculate('maintenance', { ...data, exemptionEvidence: '' }).approvable, false);
  assert.equal(Risk.calculate('maintenance', { ...data, answers: { ...data.answers, wear: 2 } }).approvable, false);
});
test('Critical use needs daily verification and qualification requires post-change review', () => {
  const data = input(); data.answers.impact = 4;
  assert.equal(Risk.calculate('verification', data).value, 1);
  assert.ok(Risk.calculate('qualification', data).reasons.some((reason) => reason.includes('cambios')));
});
test('Answers outside the questionnaire domain are incomplete', () => {
  for (const invalid of [null, '1', 0, 6, 1.5, NaN]) {
    const data = input(); data.answers.use = invalid;
    assert.equal(Risk.calculate('maintenance', data).complete, false);
  }
});
test('All verification recommendations require a check before each use', () => {
  for (let level = 1; level <= 5; level++) {
    const result = Risk.calculate('verification', input(level));
    assert.equal(result.beforeEachUse, true);
    assert.match(result.label, /Antes de cada uso/);
    assert.ok(result.value === null || result.value <= 7);
  }
  const result = Risk.calculate('verification', input());
  assert.equal(result.mode, 'before_use');
  assert.equal(result.value, null);
});
test('Weekly requirement adds to the mandatory pre-use check, not replaces it', () => {
  const result = Risk.calculate('verification', { ...input(), additionalCheck: 'weekly' });
  assert.equal(result.mode, 'periodic');
  assert.equal(result.value, 7);
  assert.equal(result.beforeEachUse, true);
  assert.match(result.label, /semanal adicional/);
});
test('Verification cannot be exempted, even for a low-risk backup', () => {
  const result = Risk.calculate('verification', { ...input(), applicable: 'no', exemptionEvidence: 'Backup' });
  assert.equal(result.approvable, false);
  assert.equal(result.beforeEachUse, true);
});
test('Historical HG-RISK-1 results keep their original meaning', () => {
  const previous = Risk.calculate('verification', input(), 'HG-RISK-1');
  assert.equal(previous.value, 30);
  assert.equal(previous.version, 'HG-RISK-1');
  assert.equal(previous.beforeEachUse, undefined);
  assert.equal(Risk.calculate('verification', input()).value, null);
});

test('Calendar verification offers monthly, weekly and daily without forcing pre-use', () => {
  for (const days of [30,7,1]) {
    const result = Risk.calculate('verification', { ...input(), verificationPolicy: 'calendar-v3', verificationFrequency: String(days) });
    assert.equal(result.version, 'HG-RISK-3'); assert.equal(result.value, days);
    assert.equal(result.beforeEachUse, false); assert.equal(result.approvable, true);
    assert.doesNotMatch(result.label, /Antes de cada uso/);
  }
  for (const days of ['',14,60]) assert.equal(Risk.calculate('verification', { ...input(), verificationPolicy: 'calendar-v3', verificationFrequency: days }).approvable, false);
});
test('A less strict selection needs justification and cannot exceed documented limits', () => {
  const data = { ...input(5), verificationPolicy: 'calendar-v3', verificationFrequency: '30' };
  assert.equal(Risk.calculate('verification', data).approvable, false);
  data.frequencyReason = 'Control semanal de referencia y tendencia documentada estable.';
  assert.equal(Risk.calculate('verification', data).approvable, true);
  assert.equal(Risk.calculate('verification', { ...data, requirement: 'required', requirementRef: 'Procedimiento controlado', maxInterval: '7' }).approvable, false);
  assert.equal(Risk.calculate('verification', input(), 'HG-RISK-2').beforeEachUse, true);
});

/* Internal decision policy, not a normative interval table. */
(function (root) {
  'use strict';
  const version = 'HG-RISK-2';
  const kinds = {
    maintenance: { label: 'Mantenimiento preventivo', service: 'Mantenimiento proveedor', unit: 'months', bands: [24, 12, 6, 3] },
    verification: { label: 'Verificación', service: 'Verificación interna', unit: 'days', bands: [null, 7, 7, 1] },
    calibration: { label: 'Calibración', service: 'Calibración', unit: 'months', bands: [24, 12, 6, 3] },
    qualification: { label: 'Calificación', service: 'Calificación', unit: 'months', bands: [36, 24, 12, 6] }
  };
  const questions = [
    { id: 'use', label: '¿Con qué frecuencia se usa?', options: ['Una vez al mes o menos', 'Una vez por semana', 'Varios días por semana', 'Todos los días', 'Uso continuo / varios turnos'], weights: [3, 3, 2, 1] },
    { id: 'redundancy', label: '¿Existe respaldo disponible y apto para el mismo uso?', options: ['Es un backup; principal disponible y controlado', 'Respaldo equivalente disponible', 'Respaldo parcial o externo', 'Respaldo limitado y difícil de activar', 'Único equipo; sin alternativa'], weights: [2, 1, 1, 1] },
    { id: 'impact', label: '¿Qué impacto tendría una falla o un resultado incorrecto?', options: ['Sin impacto en resultados ni seguridad', 'Trabajo auxiliar; impacto menor', 'Repetición de análisis / demora', 'Decisiones de calidad o liberación afectadas', 'Riesgo de seguridad, inocuidad o cumplimiento'], weights: [4, 4, 5, 4] },
    { id: 'wear', label: '¿Qué desgaste, complejidad o deriva presenta?', options: ['Pasivo; sin componentes de desgaste', 'Bajo; sistema simple y estable', 'Moderado; componentes reemplazables', 'Alto; óptica, fluidos o ajustes sensibles', 'Muy alto; desgaste o deriva frecuente'], weights: [4, 2, 3, 2] },
    { id: 'history', label: '¿Cómo fue el desempeño en los últimos 24 meses?', options: ['Al menos 2 ciclos conformes y estables', 'Un ciclo conforme; historia aún limitada', 'Sin evidencia suficiente / equipo nuevo', 'Desviación o falla aislada', 'Fallas o resultados fuera de tolerancia repetidos'], weights: [3, 3, 4, 3] },
    { id: 'detection', label: '¿Qué tan fácil es detectar una desviación antes de usar resultados?', options: ['Control independiente antes de cada uso', 'Controles documentados frecuentes', 'Controles periódicos; no en cada uso', 'Detección difícil o tardía', 'Sin controles efectivos'], weights: [2, 5, 4, 3] },
    { id: 'environment', label: '¿Qué exigencia tiene el ambiente o el manejo?', options: ['Ambiente controlado; equipo fijo', 'Cambios menores controlados', 'Humedad, polvo o uso exigente moderado', 'Traslados / vibración / químicos frecuentes', 'Condiciones severas o fuera de especificación'], weights: [3, 2, 2, 2] },
    { id: 'tolerance', label: '¿Qué exigencia tiene la medición o función prevista?', options: ['Función auxiliar; sin medición relevante', 'Tolerancia amplia; margen documentado', 'Exigencia analítica moderada', 'Tolerancia estrecha / medición crítica', 'Exigencia muy alta / estándar de referencia'], weights: [1, 3, 5, 4] },
    { id: 'changes', label: '¿Hubo cambios, reparaciones o traslado relevante?', options: ['Sin cambios; estado evaluado', 'Cambio menor evaluado sin impacto', 'Cambio previsto / alcance por confirmar', 'Reparación o traslado con impacto posible', 'Cambio mayor sin evaluación posterior'], weights: [1, 2, 2, 5] }
  ];
  const sourceLinks = [
    { label: 'ILAC-G24 / OIML D 10:2022 · intervalos y controles intermedios', url: 'https://www.oiml.org/en/files/pdf_d/d010-e22.pdf' },
    { label: 'OMS · mantenimiento y calibración por equipo', url: 'https://extranet.who.int/lqsi/content/decide-method-maintenance-and-calibration-each-piece-equipment' },
    { label: 'OMS · recalificación después de cambios y revisión histórica', url: 'https://iris.who.int/bitstream/handle/10665/43443/WHO_TRS_937_eng.pdf' }
  ];
  function calculateV1(kind, input) {
    const config = kinds[kind];
    if (!config) throw new Error('Disciplina desconocida');
    const answers = input.answers || {};
    const index = Object.keys(kinds).indexOf(kind);
    const missing = questions.filter((q) => !Number.isInteger(answers[q.id]) || answers[q.id] < 1 || answers[q.id] > 5).map((q) => q.id);
    if (missing.length) return { complete: false, missing, score: null, label: 'Evaluación incompleta' };
    const contributions = questions.map((q) => ({ id: q.id, value: answers[q.id], weight: q.weights[index], points: (answers[q.id] - 1) * q.weights[index] }));
    const maximum = contributions.reduce((sum, q) => sum + 4 * q.weight, 0);
    const score = Math.round(100 * contributions.reduce((sum, q) => sum + q.points, 0) / maximum);
    const band = score >= 75 ? 3 : score >= 50 ? 2 : score >= 25 ? 1 : 0;
    const reasons = [];
    const blockers = [];
    let value = config.bands[band];
    if (kind === 'verification' && answers.impact >= 4) { value = 1; reasons.push('Impacto alto: verificar cada día de uso y según el método.'); }
    if (kind !== 'verification' && answers.history >= 4) { value = Math.min(value, 6); reasons.push('Desviaciones recientes: intervalo máximo propuesto de 6 meses.'); }
    if (kind !== 'verification' && answers.history !== 1 && value > 12) { value = 12; reasons.push('Sin 2 ciclos conformes documentados: no se propone ampliar más de 12 meses.'); }
    if (input.requirement === 'unknown' || !['none', 'required'].includes(input.requirement)) blockers.push('Confirmar requisitos del fabricante, método y procedimiento interno.');
    const cap = Number(input.maxInterval);
    if (input.requirement === 'required') {
      if (!Number.isInteger(cap) || cap <= 0 || cap > 99999 || !String(input.requirementRef || '').trim()) blockers.push('Indicar intervalo máximo entero positivo y referencia del requisito obligatorio.');
      else { value = Math.min(value, cap); reasons.push('Limitado por el requisito documentado: ' + cap + ' ' + (config.unit === 'days' ? 'días' : 'meses') + '.'); }
    }
    let mode = 'periodic';
    if (input.applicable === 'no') {
      if (input.requirement !== 'none' || !String(input.exemptionEvidence || '').trim()) blockers.push('La no aplicabilidad exige descartar requisitos obligatorios y documentar evidencia.');
      if (answers.impact > 2 || (kind === 'maintenance' && answers.wear !== 1) || (kind === 'calibration' && answers.tolerance !== 1)) blockers.push('El riesgo / función declarados no permiten justificar no aplicabilidad con esta política.');
      mode = 'none'; value = null;
      reasons.push('No aplica requiere aprobación técnica documentada; no significa ausencia de controles.');
    } else if (input.applicable !== 'yes') blockers.push('Confirmar aplicabilidad de la disciplina.');
    if (!String(input.evidence || '').trim()) blockers.push('Documentar el uso previsto y la evidencia de la evaluación.');
    if (answers.history === 1 && !String(input.historyRef || '').trim()) blockers.push('Referenciar los dos ciclos conformes declarados.');
    if (kind === 'qualification') reasons.push('Reevaluar tras cambios, reparación mayor, traslado o pérdida de desempeño, además del intervalo periódico.');
    if (kind === 'verification') reasons.push('La verificación no sustituye la calibración. Aplicar controles antes de uso cuando el método lo requiera.');
    return { complete: true, approvable: !blockers.length, score, band, risk: ['Bajo', 'Moderado', 'Alto', 'Muy alto'][band], value, unit: config.unit, mode, reasons, blockers, contributions,
      version: 'HG-RISK-1', label: mode === 'none' ? 'No aplica · justificado' : intervalLabel(value, config.unit) };
  }
  function calculate(kind, input, policyVersion = input.verificationPolicy === 'calendar-v3' ? 'HG-RISK-3' : version) {
    const result = calculateV1(kind, input);
    if (kind === 'verification' && policyVersion === 'HG-RISK-3') {
      result.version = 'HG-RISK-3'; result.beforeEachUse = false; result.mode = 'periodic';
      if (!result.complete) return result;
      const suggested = input.answers.impact >= 4 ? 1 : [30,7,7,1][result.band];
      const chosen = Number(input.verificationFrequency);
      result.suggestedValue = suggested; result.value = [1,7,30].includes(chosen) ? chosen : suggested;
      if (![1,7,30].includes(chosen)) result.blockers.push('Selecciona verificación mensual, semanal o diaria.');
      if (chosen > suggested && String(input.frequencyReason || '').trim().length < 10) result.blockers.push('Justifica técnicamente una frecuencia menos estricta que la sugerida (mínimo 10 caracteres).');
      if (input.requirement === 'required' && chosen > Number(input.maxInterval)) result.blockers.push('La frecuencia seleccionada supera el máximo obligatorio documentado.');
      if (input.applicable !== 'yes') result.blockers.push('Selecciona una frecuencia de verificación aplicable.');
      result.approvable = result.blockers.length === 0;
      result.label = intervalLabel(result.value, 'days');
      result.reasons = ['Sugerencia por riesgo: ' + intervalLabel(suggested, 'days') + '. Frecuencia elegida: ' + result.label + '.', 'No se exige control antes de cada uso por defecto. Prevalecen requisitos del fabricante y procedimiento.'];
      return result;
    }
    if (policyVersion === 'HG-RISK-1') {
      if (kind === 'verification' && result.complete) {
        const value = [30, 7, 1, 1][result.band];
        result.value = input.requirement === 'required' && Number(input.maxInterval) > 0 ? Math.min(value, Number(input.maxInterval)) : value;
        if (input.answers.impact >= 4) result.value = Math.min(result.value, 1);
        if (result.mode === 'none') result.value = null;
        result.label = result.mode === 'none' ? 'No aplica · justificado' : intervalLabel(result.value, 'days');
      }
      return result;
    }
    result.version = version;
    if (kind !== 'verification') return result;
    result.beforeEachUse = true;
    if (!result.complete) { result.label = 'Antes de cada uso · control adicional pendiente de evaluar'; return result; }
    let value = kinds.verification.bands[result.band];
    if (input.answers.impact >= 4) value = 1;
    if (input.additionalCheck === 'weekly') value = Math.min(value || 7, 7);
    if (input.requirement === 'required' && Number.isInteger(Number(input.maxInterval)) && Number(input.maxInterval) > 0) value = Math.min(value || 7, Number(input.maxInterval), 7);
    result.value = value;
    result.mode = value === null ? 'before_use' : 'periodic';
    result.blockers = result.blockers.filter((text) => !text.includes('no aplicabilidad') && !text.includes('riesgo / función'));
    if (input.applicable !== 'yes') result.blockers.push('Todos los equipos requieren verificación antes de cada uso; no admite exención.');
    result.approvable = result.blockers.length === 0;
    result.reasons = ['Regla interna del laboratorio: verificar todos los equipos antes de cada uso.', 'El control periódico es adicional: nunca sustituye el control previo al uso.', 'Documentar el procedimiento, criterio de aceptación y resultado. La verificación no sustituye la calibración.'];
    if (input.additionalCheck === 'weekly') result.reasons.push('El procedimiento exige control semanal adicional.');
    result.label = resultLabel(result);
    return result;
  }
  function resultLabel(result) {
    if (result.beforeEachUse || result.mode === 'before_use') return 'Antes de cada uso' + (result.mode === 'periodic' && result.value ? ' + ' + intervalLabel(result.value, 'days').toLowerCase() + ' adicional' : '');
    return result.mode === 'none' ? 'No aplica · justificado' : intervalLabel(result.value, result.unit);
  }
  function intervalLabel(value, unit) {
    if (unit === 'days') return ({ 1: 'Diaria / día de uso', 7: 'Semanal', 30: 'Mensual (30 días)' })[value] || 'Cada ' + value + ' días';
    return ({ 3: 'Trimestral', 6: 'Semestral', 12: 'Anual', 24: 'Bienal (cada 2 años)', 36: 'Cada 3 años' })[value] || 'Cada ' + value + ' meses';
  }
  const disciplineQuestions = {
    maintenance: {
      wear: ['¿Qué desgaste físico o necesidad de servicio presenta?', ['Pasivo; sin componentes de desgaste', 'Bajo; componentes simples y estables', 'Moderado; consumibles o piezas reemplazables', 'Alto; óptica, bombas o fluidos sensibles', 'Muy alto; desgaste frecuente documentado']],
      history: ['¿Qué muestran los últimos servicios preventivos?', ['Dos o más ciclos conformes documentados', 'Un ciclo conforme documentado', 'Sin historial suficiente de mantenimiento', 'Una falla o desviación aislada', 'Fallas repetidas o servicios no conformes']],
      detection: ['¿Se detecta el deterioro antes de afectar el uso?', questions[5].options],
      tolerance: ['¿Qué exigencia tiene la función que debe conservar el servicio?', questions[7].options],
      changes: ['¿Hubo reparaciones, traslados o modificaciones mecánicas?', questions[8].options]
    },
    verification: {
      wear: ['¿Qué inestabilidad puede aparecer entre controles?', ['Sistema pasivo y estable', 'Baja variabilidad documentada', 'Variabilidad moderada controlable', 'Alta sensibilidad a ajustes o condiciones', 'Desviaciones frecuentes entre controles']],
      history: ['¿Qué muestran los controles de verificación de esta disciplina?', ['Dos o más ciclos conformes documentados', 'Un ciclo conforme documentado', 'Sin historial suficiente de verificación', 'Un control fuera de aceptación', 'Controles fuera de aceptación repetidos']],
      detection: ['¿El control detecta errores antes de liberar resultados?', ['Control independiente antes de cada uso', 'Control documentado frecuente', 'Control periódico; no en cada uso', 'Detecta desviaciones de forma tardía', 'No existe control efectivo documentado']],
      tolerance: ['¿Qué tan estrecho es el criterio de aceptación del control?', questions[7].options],
      changes: ['¿Hubo ajustes o cambios que puedan invalidar el control?', questions[8].options]
    },
    calibration: {
      wear: ['¿Qué deriva metrológica presenta el sistema de medición?', ['Sin medición relevante ni deriva aplicable', 'Deriva baja; sistema simple y estable', 'Deriva moderada controlable', 'Medición sensible a ajustes o desgaste', 'Deriva frecuente documentada']],
      history: ['¿Qué muestran los certificados y tendencias de calibración?', ['Dos o más ciclos conformes y estables', 'Un ciclo conforme documentado', 'Sin certificados o historial suficiente', 'Una desviación fuera de tolerancia', 'Desviaciones fuera de tolerancia repetidas']],
      detection: ['¿Los controles intermedios detectan una pérdida de exactitud?', questions[5].options],
      tolerance: ['¿Qué exigencia tiene la magnitud y tolerancia de medición?', questions[7].options],
      changes: ['¿Hubo ajustes, reparaciones o traslado que afecten la medición?', questions[8].options]
    },
    qualification: {
      wear: ['¿Qué complejidad tiene el sistema que debe calificarse?', ['Sistema pasivo y simple', 'Sistema simple y estable', 'Varias funciones o componentes reemplazables', 'Sistema integrado con ajustes sensibles', 'Sistema complejo con inestabilidad frecuente']],
      history: ['¿Qué evidencia existe de instalación, operación y desempeño?', ['Dos o más ciclos conformes documentados', 'Un ciclo conforme documentado', 'Sin historial suficiente de calificación', 'Un incumplimiento de desempeño', 'Incumplimientos repetidos de desempeño']],
      detection: ['¿Los controles rutinarios detectan pérdida del estado calificado?', questions[5].options],
      tolerance: ['¿Qué exigencia tiene el desempeño para el uso previsto?', questions[7].options],
      changes: ['¿Cambió la instalación, software, configuración o uso previsto?', questions[8].options]
    }
  };
  function questionsFor(kind) {
    return questions.map((q) => {
      const specific = disciplineQuestions[kind]?.[q.id];
      return specific ? { ...q, label: specific[0], options: specific[1] } : { ...q };
    });
  }
  const api = { version, kinds, questions, questionsFor, sourceLinks, calculate, intervalLabel, resultLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LabRisk = api;
})(typeof window !== 'undefined' ? window : globalThis);

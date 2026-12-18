# LabControl-EquiposHG

App web estática para gestión de equipos de laboratorio con sesiones Supabase, roles y despliegue en Netlify.

Proyecto Supabase conectado: `LabControl-Equipment` (`https://jfyetfdtytsfphwgjkwa.supabase.co`).

## Configuración

1. Las migraciones SQL están en `supabase/migrations/`.
2. `app-config.js` ya apunta al proyecto Supabase creado.
3. Para usar otro proyecto, completa `app-config.js`:

```js
window.LABCONTROL_CONFIG = {
  supabaseUrl: "https://TU-PROYECTO.supabase.co",
  supabasePublishableKey: "sb_publishable_TU_LLAVE_PUBLICA"
};
```

## Sesiones y roles

El primer usuario que se registre queda como `Administrador`.
Los usuarios siguientes quedan como `Visualizador`, salvo que el administrador haya creado previamente una invitación con otro nivel.

- `Administrador`: acceso total y gestión de usuarios.
- `Editor operativo`: equipos, planes y bitácora, sin gestión de usuarios.
- `Solo visualización`: consulta sin edición.

## Despliegue Netlify

Publica esta carpeta como sitio estático. El archivo `netlify.toml` ya define esta carpeta como directorio publicado.

## Evaluación de Frecuencias

La sección **Evaluaciones** muestra todos los equipos y cuatro disciplinas:
mantenimiento preventivo, verificación, calibración y calificación. Los equipos sin respuestas
aparecen como pendientes; no se infieren respuestas desde la frecuencia existente.

1. Abrir la evaluación integral desde la sección o desde la ficha del equipo.
2. Responder los nueve criterios comunes una sola vez. Confirmar requisitos y evidencia específicos
   para cada disciplina; las cuatro recomendaciones se recalculan juntas.
3. Guardar cuatro resultados de una revisión integral en una única transacción. Se pueden registrar evaluaciones con evidencia pendiente,
   pero no aprobarlas hasta resolverla.
4. Administradores y editores pueden aprobar un intervalo igual o menor que el recomendado,
   indicar fundamento y fecha de revisión y, opcionalmente, aplicarlo al plan maestro.
5. La aplicación se realiza en una transacción. Si el plan cambió desde la evaluación, se requiere
   una nueva revisión. Las tareas ya agendadas no se reprograman; los eventos históricos no cambian.

### Política HG-RISK-2 (Vigente)

La condición de uso se responde una vez por equipo. `submit_equipment_risk_batch` impone las mismas
respuestas a los cuatro resultados, registra un `batch_id` y guarda todo o nada. Los resultados
se aprueban por disciplina porque los requisitos y certificados no son intercambiables.

**Verificación obligatoria de todos los equipos antes de cada uso** es una regla interna del
laboratorio, no una periodicidad universal atribuida a ISO 17025. Nunca puede eximirse. La matriz
recomienda controles adicionales: ninguno por calendario con riesgo bajo, semanal con riesgo
moderado/alto, diario con riesgo muy alto o impacto alto. Un requisito semanal explícito agrega
ese control incluso con riesgo bajo; un requisito más estricto prevalece.

`before_each_use` representa un control por uso, no una visita anual ni un plazo de un día.
Un plan exclusivamente por uso no tiene `next_due`, no genera vencimientos artificiales y no
proyecta un número de ejecuciones/costo sin información de uso. Los planes con control adicional
conservan tanto el control por uso como su intervalo de calendario.

Los registros HG-RISK-1 no se modifican y mantienen su cálculo histórico. Para revisar una
verificación antigua se exige la nueva política. Al recuperar respuestas anteriores contradictorias,
el criterio queda vacío para revisión humana. No se selecciona una respuesta arbitrariamente.

`operations/backfill-risk-from-maintenance.sql` permite reutilizar el cuestionario más reciente
de mantenimiento para generar únicamente las disciplinas faltantes. Conserva la evaluación original,
registra su ID como procedencia y deja requisitos/aplicabilidad específicos pendientes de revisión;
no copia aprobaciones ni evidencia técnica entre disciplinas. Ejecutar con un actor autorizado
mediante `psql -v actor_id=<UUID> -f operations/backfill-risk-from-maintenance.sql`.
La operación es transaccional e idempotente, y comprueba que no cambien el inventario, los planes,
la bitácora ni las evaluaciones preexistentes. La cobertura integral reconoce respuestas comunes
también cuando proceden de una evaluación histórica, sin exigir reescribirla en un nuevo lote.

Migración: `20261218145030_unified_equipment_assessment.sql`. Prueba transaccional adicional:
`tests/unified-risk-database.sql`. La migración no cambia frecuencias, fechas ni evaluaciones previas.

### Política Inicial y Motor

`risk-engine.js` contiene el cálculo puro y las referencias; `risk-ui.js`, presentación y acceso
al módulo; `risk.css`, el diseño del espacio de trabajo. El servidor recalcula con
`calculate_equipment_risk`; no confía en el resultado enviado desde el navegador.
El motor histórico permanece en `calculate_equipment_risk_v1`.

La fórmula es `100 * sum((nivel - 1) * peso) / sum(4 * peso)`, redondeada al entero más próximo.
Los pesos por disciplina están visibles en el desglose del resultado. Los cortes de riesgo son
25, 50 y 75. Los intervalos son una **política interna propuesta**, no una tabla prescriptiva
de ISO 17025, ILAC ni Coca-Cola. La matriz no acredita cumplimiento normativo.

Los máximos del fabricante/método/procedimiento prevalecen. Sin evidencia de dos ciclos conformes
no se propone superar 12 meses; ampliar el intervalo vigente también exige esos ciclos. No aplica
requiere evidencia y compatibilidad con función/riesgo. La calificación incluye reevaluación
después de cambios. Para adaptar pesos/umbrales, versionar la política, actualizar ambos motores,
validar su concordancia y conservar las evaluaciones de versiones anteriores.

### Migraciones y Compatibilidad

- `20261217134326_equipment_risk_assessments.sql`: tabla con RLS, cálculo servidor, aprobaciones
  y aplicación transaccional; agrega `frequency_days` e `is_suspended` a `service_plans`.
- `20261217135244_equipment_risk_combined_services.sql`: protege las reglas combinadas de
  calibración/mantención. No permite que una exención retire silenciosamente ambas disciplinas.
- Las reglas suspendidas permanecen en Supabase; una exención no borra el plan anterior.
- Intervalos en días tienen precedencia sobre meses; fechas y costos anualizados respetan la unidad.
- La evaluación no cambia por sí sola la autorización operacional; esta sigue dependiendo de los
  criterios existentes y del plan vigente aprobado/aplicado.
- No se generan datos demo automáticamente al cargar un inventario remoto vacío.

### Verificación

```sh
node --test tests/risk-engine.test.cjs
NODE_PATH=/ruta/a/node_modules node --test tests/risk-ui.test.cjs
node build-app.js
```

Las pruebas UI usan Playwright, Chrome y datos sintéticos aislados; generan capturas en
`test-artifacts/` (ignorado por Git). Cubren permisos de visualización, flujo de evaluación/aprobación,
estados vacíos/error, paginación de 1005 equipos y vistas de 1440/1024/768/390 px.
`tests/risk-database.sql` prueba RLS, aprobación, suspensión, servicios combinados y detección
de planes modificados con datos transitorios, siempre dentro de `BEGIN ... ROLLBACK`.

Referencias: [ILAC-G24/OIML D 10:2022](https://www.oiml.org/en/files/pdf_d/d010-e22.pdf),
[OMS, gestión del mantenimiento/calibración](https://extranet.who.int/lqsi/content/decide-method-maintenance-and-calibration-each-piece-equipment),
[OMS, calificación/recalificación](https://iris.who.int/bitstream/handle/10665/43443/WHO_TRS_937_eng.pdf).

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

Los equipos Fuera de servicio permanecen en inventario y bitácora, pero quedan excluidos de
todos los dashboards: indicadores, valorización, filtros/drill-down, salud, proyecciones,
costos, proveedores y cobertura de evaluaciones. `dashboardEquipments` centraliza el criterio;
las exportaciones de dashboards/costos usan el mismo universo. Observación no se excluye por
esta regla (conserva sus restricciones operativas anteriores). El listado de Equipos muestra
solo la columna de frecuencia preventiva; la frecuencia general sigue disponible en las fichas.

1. Abrir la evaluación desde la sección o desde la ficha del equipo y elegir una disciplina.
2. Completar su matriz independiente y confirmar los requisitos y evidencias específicos.
3. Guardar el borrador editable, incluso incompleto. Enviar a aprobación cuando no existan pendientes;
   solo entonces se crea una propuesta histórica de esa disciplina.
4. Administradores y editores pueden aprobar un intervalo igual o menor que el recomendado,
   indicar fundamento y fecha de revisión y, opcionalmente, aplicarlo al plan maestro.
5. La aplicación se realiza en una transacción. Si el plan cambió desde la evaluación, se requiere
   una nueva revisión. Las tareas ya agendadas no se reprograman; los eventos históricos no cambian.

### Verificación HG-RISK-3 y Reportes Privados

Desde el 23-12-2026 la matriz de verificación usa HG-RISK-3: mensual (30 días), semanal (7 días)
o diaria (1 día). No impone control antes de cada uso. Sugiere 30/7/7/1 días según riesgo;
impacto alto sugiere diario. El evaluador elige y fundamenta cualquier intervalo menos estricto
que la sugerencia. Nunca puede superar requisitos obligatorios documentados. Administradores y
editores aprueban y aplican expresamente; los borradores no cambian las frecuencias vigentes.
HG-RISK-1/2 conservan su cálculo y decisiones originales. Las otras tres disciplinas siguen HG-RISK-2.

Migraciones: `20261223120000_calendar_verification_reports.sql` y
`20261223121500_report_explicit_privileges.sql`, aditivas y sin actualizar filas reales.
El plan guarda la frecuencia calendario y `before_each_use=false` al aplicar HG-RISK-3.
Editar un plan histórico sin cambiar su frecuencia conserva su bandera anterior.

La lista de equipos incluye una columna ordenable de mantenimiento preventivo y el último reporte.
Desde la ficha: **Reportes de servicio > Adjuntar reporte**. Admite PDF/JPG/PNG hasta 20 MB;
se verifica la firma del archivo, sin aceptar HTML disfrazado. `equipment-reports.js` separa
presentación, carga y almacenamiento. La tabla `equipment_reports` conserva versiones anteriores;
el último se determina por fecha del reporte y fecha de carga. Adjuntar no cambia planes ni costos.
El bucket `equipment-reports` es privado: usuarios habilitados pueden consultar, administradores
y editores adjuntar. Cada apertura firma un enlace de 5 minutos. No se almacenan enlaces públicos.
La base exige que el objeto exista y coincida en propietario, tamaño y MIME; no concede edición
ni borrado de metadatos ni borrado de objetos ya referenciados. La limpieza de archivos huérfanos
usa exclusivamente la API de Storage. Pruebas: `tests/calendar-reports-database.sql` (ROLLBACK).

Corrección de carga: `20261223123000_fix_report_storage_rls.sql` califica `objects.name` en
la política INSERT de Storage. La referencia anterior `name` se resolvía como `equipments.name`
dentro de la subconsulta y rechazaba incluso a administradores. No se deshabilita RLS ni se hace
público el bucket. `tests/report-storage-rls.sql` reproduce el INSERT como rol authenticated
(no como propietario de la base), verifica administrador/editor, consulta, usuario inactivo
y equipo inexistente, y termina en ROLLBACK. La corrección es inmediata en Supabase y no
requiere reconstruir el frontend.

### Política Histórica HG-RISK-2

Las cuatro disciplinas tienen matrices independientes (`HG-MATRIX-1`), con preguntas adaptadas
a mantenimiento, verificación, calibración y calificación. Las dimensiones, pesos y fórmula de
HG-RISK-2 se conservan; las decisiones históricas no se reinterpretan con las nuevas preguntas.
`submit_equipment_risk_batch` permanece para compatibilidad histórica, pero la interfaz ya no lo usa.

### Borradores y Decisiones Vigentes

Migración aditiva: `20261218210000_independent_risk_drafts.sql`. Agrega un borrador compartido
por equipo/disciplina con RLS y escritura exclusiva mediante RPC para administradores y editores.
`save_equipment_risk_draft` admite respuestas incompletas, actualiza el mismo borrador y comprueba
la revisión esperada para evitar sobrescrituras concurrentes. Un guardado idéntico no incrementa
la revisión. `submit_equipment_risk_draft` valida evidencia y genera solo una propuesta de esa
disciplina; repetir el envío de la misma revisión devuelve el mismo registro.
Los RPC de borradores son SECURITY DEFINER intencionalmente: la tabla no concede escritura
directa a authenticated; ambos validan auth.uid(), el rol real del perfil y los parámetros,
usan search_path vacío y bloquean el equipo/borrador. El aviso del asesor sobre su ejecución
por authenticated es esperado para estos dos puntos de entrada. Se verificó denegación a visores.

Guardar o enviar no cambia el plan ni la aprobación vigente. La aprobación/aplicación sigue
siendo explícita y transaccional. `latestRisk` prioriza la última aprobación por fecha de aprobación;
una propuesta posterior nunca la desplaza. El resumen muestra separadamente si fue aplicada.
El historial se agrupa por disciplina, está cerrado inicialmente y distingue aprobación vigente,
aprobaciones anteriores, propuesta pendiente y revisiones históricas. No borra ni modifica filas.
Esto ordena también Mastersizer sin alterar ninguna frecuencia ni decisión existente.

La evidencia ofrece impresión/PDF, matriz coloreada de intervalos, respuestas, referencias,
versión de política, identificación del registro y datos de la decisión. Los colores son semánticos
y van acompañados de niveles y rangos numéricos. Prueba SQL: `tests/independent-risk-database.sql`
(datos sintéticos y `ROLLBACK`, permisos editor/visor, concurrencia y envíos idempotentes).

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
verificación antigua se exige la nueva política. Cada matriz recupera solamente sus antecedentes;
no se copian automáticamente respuestas entre disciplinas.

`operations/backfill-risk-from-maintenance.sql` permite reutilizar el cuestionario más reciente
de mantenimiento para generar únicamente las disciplinas faltantes. Conserva la evaluación original,
registra su ID como procedencia y deja requisitos/aplicabilidad específicos pendientes de revisión;
no copia aprobaciones ni evidencia técnica entre disciplinas. Ejecutar con un actor autorizado
mediante `psql -v actor_id=<UUID> -f operations/backfill-risk-from-maintenance.sql`.
La operación es transaccional e idempotente, y comprueba que no cambien el inventario, los planes,
la bitácora ni las evaluaciones preexistentes. La cobertura actual cuenta equipos con las cuatro
disciplinas aprobadas, sin exigir respuestas iguales ni reescribir antecedentes históricos.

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

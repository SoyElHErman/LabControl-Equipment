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

La sección **Evaluaciones** muestra todos los equipos y cuatro disciplinas independientes:
mantenimiento preventivo, verificación, calibración y calificación. Los equipos sin respuestas
aparecen como pendientes; no se infieren respuestas desde la frecuencia existente.

1. Abrir una evaluación desde la sección o desde la ficha del equipo.
2. Responder los nueve criterios, confirmar aplicabilidad y requisitos, y documentar evidencia.
3. Guardar una revisión inmutable. Se pueden registrar evaluaciones con evidencia pendiente,
   pero no aprobarlas hasta resolverla.
4. Administradores y editores pueden aprobar un intervalo igual o menor que el recomendado,
   indicar fundamento y fecha de revisión y, opcionalmente, aplicarlo al plan maestro.
5. La aplicación se realiza en una transacción. Si el plan cambió desde la evaluación, se requiere
   una nueva revisión. Las tareas ya agendadas no se reprograman; los eventos históricos no cambian.

### Política HG-RISK-1

`risk-engine.js` contiene el cálculo puro y las referencias; `risk-ui.js`, presentación y acceso
al módulo; `risk.css`, el diseño del espacio de trabajo. El servidor recalcula con
`calculate_equipment_risk`; no confía en el resultado enviado desde el navegador.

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

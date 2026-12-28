# Centro de Control Operacional

## Arquitectura

`operations-model.js` calcula un modelo puro a partir de los registros ya cargados de
Supabase. `command-center.js` presenta la vista Operación y sus listados; la vista
Analítica mantiene los gráficos, tabla de salud y proyecciones existentes.
`command-center.css` actualiza el espacio de trabajo compartido y define los nuevos
widgets. No se agregan consultas, tablas, migraciones ni escrituras automáticas.

## Reglas

- Fuera de servicio queda excluido. Operación, agenda y brechas consideran activos
  (Operativo o En mantenimiento). La valorización incluye también Observación.
- Los indicadores de estado son una foto actual. El periodo seleccionado afecta
  costos y eventos históricos; la planificación usa los próximos 90 días desde hoy.
- La cola unifica tareas Planificado con el siguiente vencimiento de su servicio.
  Si hay una tarea vinculada al mismo equipo y tipo de servicio, no duplica el
  vencimiento. Una programación posterior al vencimiento queda identificada como
  fuera de plazo y no cuenta como coordinación en plazo.
- Coordinación = vencimientos a 90 días con tarea programada entre hoy y su fecha
  límite / vencimientos a 90 días. Sin vencimientos se muestra un guion, no 0%.
- El gráfico muestra tareas programadas y vencimientos pendientes de coordinación,
  no predicciones de fallas ni nuevas tareas creadas automáticamente.
- Evidencia pendiente exige una última ejecución registrada en el plan. Se busca
  un reporte del mismo equipo, disciplina y fecha igual o posterior a esa ejecución.
  Un servicio combinado necesita cobertura de mantenimiento y calibración, mediante
  un reporte combinado o dos individuales. No valida el contenido del PDF.
- Plan preventivo incompleto significa ausencia de plan con vencimiento válido y
  de exención documentada. Evaluación incompleta significa falta de aprobación de
  una o más de las cuatro disciplinas. No modifica decisiones ya aprobadas.
- Si fallan reportes o evaluaciones, sus brechas se muestran como no disponibles,
  nunca como cero. Los demás datos siguen visibles.
- Se conservan filtros, vistas guardadas, orden de KPI, secciones minimizadas,
  permisos y controles de ventana. El modo del dashboard se guarda en el navegador
  mediante la persistencia existente.
- CSV incluye indicadores, cola y evidencia pendiente; PDF usa impresión de la
  vista filtrada actual. Las exportaciones mantienen los permisos existentes.

## Verificación

```sh
node --test tests/operations-model.test.cjs tests/risk-engine.test.cjs
NODE_PATH=/ruta/a/node_modules node --test tests/risk-ui.test.cjs
node build-app.js
```

Las pruebas UI usan datos sintéticos aislados, no datos de producción. Cubren
drill-down, ambos modos, filtros, permisos, secciones minimizadas, estados vacíos,
errores y 1005 equipos. Se generan capturas a 1920, 1440, 1024, 768, 390 y 320 px.

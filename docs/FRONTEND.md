# La interfaz

Quién la usa: alguien que quiere un modelo de IA en su ordenador y no tiene por qué saber qué es
una cuantización. Quien sí lo sabe encuentra todos los ajustes, pero plegados.

## Mapa

La navegación va por lo que se quiere hacer, no por la tecnología que hay debajo.

| Ruta | Para qué |
|---|---|
| `/` | Qué puede hacer mi equipo y por dónde empiezo |
| `/models` · `/models/hub` · `/models/local` · `/models/strongest` · `/models/m/:id` | Elegir un modelo |
| `/measure` · `/measure/live` · `/measure/compression` | Medir velocidad y acierto; pérdida por compresión |
| `/results` · `/results/:id` · `/results/compare?ids=a,b` | Consultar y comparar pruebas |
| `/use` · `/use/connect` | Conversar, crear imágenes, conectar otras apps |
| `/engines` | Instalar, arrancar y detener motores |
| `/settings/(general\|folders\|keys\|modules\|about)` | Ajustes |
| `/help?term=vram` | Primeros pasos, dudas y glosario |

Una página abre otra con lo que necesita en la dirección:

- `/measure?model=ID&quant=Q4_K_M&engine=llamacpp`, `/measure?local=RUTA`, `/measure?repeat=RUN_ID`
- `/use?model=ID&quant=Q4_K_M`
- `/measure/compression?model=ID`

La página que recibe los parámetros los aplica una vez y limpia la dirección (`replace`).

## Capas

```
src/
  api/         client.js (único sitio con fetch) · streams.js (SSE)
  lib/         lógica pura, sin React, probada con `node --test`
  state/       queries.js (lecturas, react-query) + lo que sigue vivo al cambiar de página:
               benchmark, quality, serve, installs, modules, connection, prefs
  i18n/        strings/<página>.js, cada uno con `es` y `en`
  ui/          sistema de componentes, sin saber nada del dominio
  components/  cómo se enseña cada concepto del dominio (Verdict, QuantName, Score, ModelPicker…)
  layout/      armazón, navegación y actividad en marcha
  pages/       una carpeta por apartado
```

Una página lee con los hooks de `state/`, pinta con `ui/` y `components/`, y deja las cuentas en
`lib/`. Tras una escritura (`api.deleteRun`, `api.saveKey`…) invalida su clave de `keys`.

## Patrones

- **Toda página es `<Page>`**: título, una frase que dice qué se consigue, como mucho una acción
  principal, y secciones. El resto de botones son secundarios.
- **Primero la conclusión, después el dato.** «Va fluido» antes que «7,9 GB».
- **Lo avanzado va en `<Disclosure>`** con un resumen de lo que hay puesto. Lo que está en
  automático se dice «Automático», no se deja en blanco sin explicar.
- **Palabra técnica imprescindible → `<Term k>`**. Si hace falta otra, se añade al glosario.
- **El color nunca va solo**: siempre con texto o icono. Los badges son para estados, no adorno.
- **Un botón que no se puede pulsar dice por qué** (`blocked`), no `disabled` a secas.
- **Cuatro estados en cada lectura**: cargando, vacío (qué habrá aquí y cómo conseguirlo), error
  (con reintento) y datos. `<QueryState>` los resuelve.
- **Borrar o cortar algo en marcha pide confirmación** con `useConfirm`, y el botón lleva el verbo.
- **Lo ya hecho se avisa con `useToast`**. El error de un formulario se enseña en el formulario.
- **Nada de simular**: sin dato se pinta «—» (`NO_DATA`), nunca 0.
- **`DEFAULT_COMPAT`** es el supuesto con el que se calcula si un modelo funciona, salvo que la
  persona elija otro. No uses otros valores: el mismo modelo saldría con dos veredictos.
- **Lo que se está rellenando se guarda con `useDraft`**. Nunca claves ni secretos.
- Las tarjetas (`<Card>`) no se anidan. Una lista de cosas iguales es una tabla o una lista con
  líneas, no una rejilla de tarjetas.
- Los datos cortos en línea van en `<Meta>`, que pone los separadores.

## Accesibilidad (WCAG 2.2 AA)

- Colores solo por token (`bg-surface`, `text-muted`…); `styles/tokens.test.js` calcula el contraste.
- Un `h1` por página (lo pone `Page`), `h2` en cada `Section`, sin saltos de nivel.
- Todo control con etiqueta visible (`Field`, `FieldGroup`) o, si es un icono, `label`.
- Zona de pulsación de 40 px (32 en botones `sm`). Texto de 13 px o más.
- Lo que cambia solo (progreso, resultado) se anuncia con `role="status"`, con mesura: el paso,
  no cada token.
- El foco vuelve a donde estaba al cerrar un diálogo; al borrar una fila, pasa a algo que siga ahí.
- Sin desplazamiento horizontal de la página a 480 px de ancho. Las tablas anchas se desplazan ellas.

## Textos

- Español de España, tuteo, frases cortas, voz activa. Nada de «¡Listo!» ni de jerga sin explicar.
- Un botón dice lo que hace: «Medir rendimiento», no «Aceptar».
- Un error dice qué ha pasado y qué hacer (`humanizeError`).
- Una cosa se llama igual en toda la app. El vocabulario común está en `strings/domain.js` y
  `strings/common.js`: prueba (no «run» ni «benchmark»), versión comprimida (no «quant»),
  motor, acierto, pregunta (no «prompt» de la batería), memoria de la gráfica.
- Los dos idiomas a la vez: `i18n.test.js` falla si falta una clave o si el código usa una sin escribir.

## Tests

`npm run test:unit` prueba `lib/`, los textos y el contraste. Lo que decide algo (qué se envía, qué
se enseña según el estado) va en `lib/` para poder probarlo.

## Desarrollo sin pisar la app instalada

El puerto 7777 puede tenerlo la app. Con el backend en otro puerto:

```powershell
$env:INFERBENCH_PORT = "7790"; $env:VITE_PORT = "5180"; npx vite --mode proxy
```

## Eventos SSE de una prueba

`state/benchmark.jsx` los convierte en `progress` (paso, porcentaje, pregunta en curso), `results` y
`failures`. Las páginas no se suscriben: usan `useBenchmark()`. Si se corta la conexión, se pregunta
a `/api/benchmark/active` y se reanuda; la prueba vive en el backend.

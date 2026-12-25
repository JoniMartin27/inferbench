# Changelog

Todos los cambios notables de InferBench. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el versionado
[SemVer](https://semver.org/lang/es/).

## [Unreleased]

## [0.4.0] - 2026-12-25

InferBench deja de depender de una lista cerrada de modelos y de una gráfica NVIDIA: usa cualquier
modelo GGUF de Hugging Face, aprovecha gráficas AMD e Intel, y estrena interfaz y un examen de
calidad mucho más difícil.

**Si vienes de la 0.3.0:**
- El TTFT, la velocidad de lectura del prompt y las notas de los modelos que razonan no se pueden
  comparar con los de versiones anteriores. Repite las mediciones que te importen.
- Los motores ya no se ven desde otros equipos de la red. Para recuperarlo, arranca la app con
  `INFERBENCH_ENGINE_HOST=0.0.0.0`.

**Sin probar en equipos reales:** las gráficas AMD e Intel, CUDA en Linux y el reparto entre varias
gráficas solo han pasado pruebas automáticas, y los modelos más grandes se han verificado contra
Hugging Face sin ejecutarlos. Si algo falla, abre una incidencia.

### Añadido
- **Todo Hugging Face**: se puede buscar, medir y usar cualquier modelo publicado en GGUF, de
  cualquier tamaño, desde Modelos, Medir y Usar. Endpoints `GET /api/models/hub/search`,
  `POST /api/models/hub` y `DELETE /api/models/hub/{id}`.
- **Gráficas AMD e Intel Arc**, en Windows y Linux, sin instalar ROCm: la app las detecta y usa la
  versión de llama.cpp y de stable-diffusion.cpp que las aprovecha. Antes iban en el procesador.
- **Linux con NVIDIA usa CUDA**. Hasta ahora se descargaba la versión de procesador.
- **Varias gráficas suman**: el veredicto y el arranque cuentan con la memoria de todas las de la
  misma marca, y llama.cpp reparte el modelo entre ellas.
- **Examen de 29 preguntas muy difíciles** (42 en total): lógica, matemáticas, código que se
  ejecuta, SQL, uso de herramientas, fiabilidad (no inventar, no obedecer órdenes escondidas,
  llevar la contraria), textos largos que se corrigen a sí mismos y lectura de imágenes.
- **Acierto por tema** en cada resultado: en qué te puedes fiar de un modelo y en qué no.
- **130 modelos nuevos** (256 en total), con lo publicado hasta diciembre de 2026: Qwen 3.5 a 4,
  Gemma 3n y 4, gpt-oss, Ministral 3, Mistral Small 4, Nemotron 3 y 3.5, Granite 4, LFM 2.5 y 3,
  GLM 4.7, OLMo 3… Hermes 3 70B, Command R+ y Qwen3 235B ya se pueden descargar. Para equipos con
  mucha memoria: DeepSeek V3 a V4.1 y R1, GLM 5.3, Kimi K3, MiniMax M3.1, Mistral Large 4 y Llama 3.1 405B.
- **llama.cpp se actualiza solo** cuando el modelo elegido necesita una versión más nueva, y se
  avisa antes de empezar.
- **Tres modelos de imagen**: Z-Image Turbo, FLUX.2 klein 4B y ERNIE-Image Turbo.
- Fecha de publicación en la ficha de cada modelo y orden «Más nuevo primero».
- **Módulos activables** en Ajustes → Funciones y endpoints `GET /api/modules` y `PUT /api/modules/{id}`.
  Cada función de la app se enciende o se apaga, arrastrando sus dependencias. Ver
  [docs/MODULES.md](docs/MODULES.md).
- **Test de paridad de traducciones** en el frontend: falla si una clave falta en inglés o en
  español.
- `core/benchmark.py` empieza a repartirse en `core/bench/` (prompts, scorers,
  clientes de streaming y juez LLM).

### Cambiado
- De cada respuesta se guardan 24.000 caracteres en vez de 4.000.
- Las recomendaciones ponen primero los modelos publicados en el último año.
- Cuando un modelo no cabe ni en la RAM se recomienda la versión más ligera sin bajar de
  Q4_K_M, que es la que menos lee del disco.
- Las pruebas con llama.cpp, Ollama, vLLM y SGLang piden al modelo que conteste sin razonar antes; en las APIs se
  deja sitio aparte para el razonamiento. Las notas de los modelos que razonan no se pueden
  comparar con las de versiones anteriores.
- **Interfaz nueva**, organizada por lo que quieres hacer: Inicio, Modelos, Medir, Resultados y
  Usar, con Motores, Ajustes y Ayuda aparte.
  - Cada modelo dice en palabras si va a funcionar en tu equipo, con el mismo veredicto en toda
    la app, y cada resultado empieza por la conclusión.
  - Lo que está en marcha (pruebas, descargas, modelo cargado) se ve y se detiene desde
    cualquier página.
  - Los términos técnicos se explican donde salen, y los ajustes finos están plegados.
  - Se maneja entera con el teclado, con tema claro y oscuro, y se adapta a ventanas estrechas.
  - La configuración MCP sale con la ruta real del programa.
- Las rutas de un módulo apagado responden `503` con `code: "module_disabled"`.
- El servidor MCP se corta entero con su módulo. Con `mcp` apagado, `/mcp` y las tools (HTTP y
  stdio) reciben `503`.
- Los «Modos / Features» de Ajustes desaparecen. Su preferencia guardada en el navegador se
  traduce sola a módulos apagados la primera vez que arranca la app nueva.
- **Los motores escuchan solo en este equipo** (`127.0.0.1`). `INFERBENCH_ENGINE_HOST=0.0.0.0`
  recupera el acceso desde la red.
- La imagen de Docker de llama.cpp pasa a `ghcr.io/ggml-org/llama.cpp`.
- Benchmark, medida de calidad y Serve se excluyen entre sí: comparten GPU y a la vez se
  falseaban. La segunda petición recibe `409` con el motivo.
- La generación de imagen usa los pasos, el tamaño y la escala propios de cada modelo cuando no
  se piden otros.

### Corregido
- Los modelos que se publican en varios ficheros (los más grandes) salían como «no publicado» en
  todas sus versiones.
- **Velocidad de lectura del prompt (prefill) en llama.cpp**: se medía con el prompt ya en caché y
  salía muy por debajo de la real. El TTFT también se mide ahora leyendo el prompt entero. Las
  cifras anteriores de ambos no son comparables con las nuevas; la velocidad de generación no cambia.
- Los modelos que razonan agotaban los tokens de la pregunta pensando y salían con un 0. Ahora
  contestan y, si aun así no llegan, el resultado lo explica.
- Al conversar con un modelo que razona, la respuesta podía llegar vacía.
- Los modelos actuales de OpenAI y Anthropic rechazaban las pruebas con un error 400.
- La memoria de conversación de los modelos híbridos se calculaba varias veces mayor de lo que
  ocupa, y se les daba menos contexto y peor veredicto del que les toca.
- **Los modelos que no caben enteros en la gráfica van más rápido.** El contexto automático llenaba
  la RAM y sacaba capas de la gráfica. Ahora se queda en 8.192 tokens si así entran más capas: en
  una RTX 3070, Qwen2.5-7B Q4_K_M con 3,8 GB para el modelo pasa de 6,6 a 12 tok/s. El contexto
  que se pide a mano no cambia.
- **«Va fluido» ya cuenta con lo que se queda la pantalla.** El veredicto y las recomendaciones
  usaban la memoria total de la gráfica, y un modelo que la llenaba arrancaba con capas fuera de
  ella. `GET /api/hardware` añade `usable_vram_gb`. La reserva se cambia con
  `INFERBENCH_GPU_RESERVE_GB`.
- Para un modelo que no cabe entero se recomienda la versión Q4_K_M, que deja más capas en la
  gráfica, y no la de más calidad.
- Serve ya no acaba en CPU cuando un benchmark ha dejado su motor encendido, y un arranque que se
  retrasa por una descarga no para la medición que haya empezado mientras tanto.
- Al reinstalar un motor, una carpeta que no instaló la app se conserva con otro nombre.
- El scorer de código aprueba soluciones correctas que usan `from __future__`.
- **TTFT inflado unos 250 ms en Windows**: las conexiones al motor iban por `localhost`, que
  prueba antes IPv6. Las cifras de TTFT anteriores no son comparables con las nuevas.
- **Instalar llama.cpp**: funciona con las versiones que hoy se publican (prereleases, `tar.gz`,
  ARM), verifica el sha256, reintenta los cortes y no deja instalaciones a medias.
- llama.cpp reciente no arrancaba con `--mlock` ni `--no-mmap`: se usa la opción que entienda
  cada binario.
- **El scorer de código funciona en la app instalada**, y su sandbox bloquea procesos, red y
  escrituras fuera de su carpeta también por las vías indirectas.
- Una ejecución que falla o se cancela se guarda como `error` o `cancelled` con su motivo, no
  como `done`. Se puede parar mientras espera turno o mientras arranca el motor.
- Una ejecución ya no se queda bloqueada si se cierra la vista que la miraba.
- El motor solo se reutiliza si coinciden el fichero, el proyector y las opciones pedidas.
- El plan de arranque deja sitio a los expertos de un MoE, recalcula las capas cuando el contexto
  lo fija el usuario y no usa la VRAM total cuando la GPU está llena.
- Serve elige una cuantización que exista en el repositorio del modelo.
- Al cerrar la app se paran los motores y contenedores que arrancó.
- Los contenedores de TGI y Ollama guardan los modelos entre arranques.
- **MCP por HTTP** respondía `500` a todo con la versión 2 del SDK, que es la que lleva la app.
  Además, sus herramientas ya no buscan el backend en el 7777 si está en otro puerto.
- **La interfaz se reengancha** a lo que esté en marcha (benchmark, barrido, medida de calidad o
  instalación) al cambiar de vista, recargar o perder la conexión.
- El progreso de instalar un motor no se veía nunca, y un fallo de instalación pasaba por éxito.
- «Comparar» distingue ejecuciones del mismo modelo con otra configuración y deja hueco, no un
  cero, donde no hay dato.
- La app espera al backend al abrirse, lo relanza si muere, avisa si otro programa ocupa el
  puerto 7777 y pregunta antes de cerrarse con trabajo a medias.

### Seguridad
- La ventana de la app lleva política de contenido (CSP) y no puede navegar a otras páginas.
- La clave del juez de calidad ya no se guarda en el historial, y se borra de las filas antiguas
  que la tuvieran.
- Electron pasa a la 42.11.16, con la mitigación de los certificados comprometidos de eMudhra
  (#58), y se cierran las vulnerabilidades conocidas de las dependencias npm (#57).
- La API rechaza peticiones de páginas web ajenas: CORS les impedía leer la respuesta, no enviar
  la orden.

## [0.3.0] - 2026-08-19

Versión de precisión: lo que InferBench recomienda ahora se apoya en lo que ha **medido**,
no en heurísticas prestadas, y el planificador deja de reventar por OOM en la máquina real.

### Añadido
- **La recomendación usa el daño de cuantización ya medido** (#56): cada fila de
  `/api/optimize/recommendations` trae `measured_damage` cuando existe medida de ESE modelo a
  ESA cuantización, y la UI la enseña junto a los bits/peso ("86,3 % mismo token que Q8_0").
  Reglas atadas con tests: la referencia no se puntúa contra sí misma, una medida a medias no
  es una medida, y **sin medir no se afirma nada**.
- **Batería de calidad de 13 prompts en tres tramos** (easy/medium/hard) con scorer auditable
  de cinco tipos de check (#54). Validada con inferencia real sobre 3 modelos × 11 prompts: la
  media crece de forma monótona con la capacidad (qwen2.5-0.5b 33,7 · llama-3.2-1b 49,0 ·
  llama-3.1-8b 69,9) y 8 de 11 prompts discriminan. Añade `prompt_version` y `scorer` a
  `benchmark_results`: sin eso, comparar notas entre runs es inválido y no se nota.
- `scripts/audit_scoring.py` (solo lectura) para re-puntuar el historial y ver techo, suelo y
  poder discriminante de cada prompt.
- **Metadatos de citación**: `CITATION.cff` y `.zenodo.json` — cada release queda archivada en
  Zenodo con un DOI citable, autor, licencia y enlace a la página del proyecto.

### Corregido
- **OOM del planificador de llama.cpp** (#55): dimensionaba contra la VRAM **total**, no la
  libre. Medido en una RTX 3070 de 8 GB con 2,4 GB ocupados por el escritorio, planificaba
  7,3 GB sobre 5,7 GB disponibles y el motor moría con `CUDA error: out of memory`. Ahora se
  acota al presupuesto real (`INFERBENCH_NATIVE_VRAM_MARGIN_GB`) y se avisa de por qué el
  contexto es menor de lo que promete la tarjeta. Sin NVML se planifica como antes.
- Esperar 120 s a un motor **ya muerto** diciendo "All connection attempts failed": ahora
  aborta al instante y enseña lo que el motor dijo al morir.
- Runs huérfanas: una fila `running` con todos sus prompts resueltos se recupera como `done`
  en vez de marcarse `interrupted`, que borraba trabajo bueno del Historial.
- **La landing no la construía ningún CI** y el bump a astro 7 la dejaba sin estilos con
  código de salida 0 (#53). Tailwind pasa a `@tailwindcss/vite`, hay job `website` con
  comprobación de que el CSS pesa >=10 KB, y `npm audit --omit=dev` queda en 0.
- Materiales de lanzamiento y catálogo puestos al día tras la 0.2.0: **126** entradas
  (124 de texto + 2 de imagen) (#52).

## [0.2.0] - 2026-08-16

Segunda versión pública. Suma dos capacidades nuevas —**servir** un modelo por **MCP** y
**generar imágenes** en local— y una forma de medir que antes no existía: **cuánta calidad
cuesta de verdad cada cuantización** (perplejidad + divergencia KL contra la referencia).
Además arregla fallos que **solo aparecían en la app empaquetada**, incluido uno que dejaba
InferBench inservible en **macOS**.

### Añadido
- **Vista Calidad — el daño real de cuantizar, medido**: `llama-perplexity --kl-divergence`
  compara cada cuantización en disco contra la mejor disponible y reporta **perplejidad,
  KL y % de tokens en los que el modelo elige la misma palabra** que la referencia. Corpus
  fijo bilingüe EN+ES (dominio público) para que las medidas sean comparables entre runs; se
  mide en CPU por defecto para no competir por la VRAM. Primera medida real sobre
  Llama-3.2-1B: a Q6_K la perplejidad sube un **0,54 %** y aun así el modelo cambia de token
  **1 de cada 13 veces** — la perplejidad tapa el daño, la KL no.
- **Piso de calidad en las recomendaciones** (`≥Q4_K_M` por defecto, `quality_floor=false`
  para ver la lista completa) y **bits/peso publicados** en cada tarjeta, en ámbar por debajo
  de 4. El Dashboard recomendaba modelos enormes a 1,5 bits sin ningún aviso, contradiciendo
  el piso que el propio optimizador ya aplicaba en la tabla de Benchmark.
- **Generación de imagen** (local): InferBench orquesta también **modelos de imagen** vía
  **[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)**, reutilizando
  **el mismo patrón** que con llama.cpp (binario CUDA precompilado de los releases de GitHub +
  pesos GGUF/safetensors de HuggingFace + server HTTP residente). Vive **dentro del modo
  Serve** y comparte el **slot único** (una GPU = un modelo a la vez, texto **o** imagen).
- **Motor `stablediffusion`** (nativo, `sd-server` en el puerto `7861`): se registra como
  motor local de **imagen**; el `ServeManager` discrimina por **modalidad** del modelo qué
  binario/instalador/args usar.
- **Catálogo con modalidad**: el schema `Model` gana el campo `modality`
  (`"text"` por defecto, `"image"` para difusión) + campos de imagen (`default_steps`,
  `default_size`) y soporte de **archivos auxiliares** (t5xxl/clip_l/vae para FLUX,
  generalizando el patrón del `mmproj` de visión). Se añaden al catálogo un modelo single-file
  garantizado (**SD-Turbo**, `sd-turbo`) como default y **FLUX.1-schnell Q4**
  (`flux.1-schnell-q4`, multi-archivo) como showcase.
- **Endpoint REST `POST /api/serve/generate`**: genera una imagen con el modelo de imagen
  servido (proxy a la API AUTOMATIC1111-compatible `/sdapi/v1/txt2img`); devuelve el PNG como
  data URL + seed, tamaño, steps y `elapsed_s`. **HTTP 409** si no hay un modelo de imagen en
  fase `ready`.
- **Tool MCP `generate_image`**: genera contra el modelo de imagen servido y **devuelve la
  imagen** (como `ImageContent` del SDK MCP, para que Claude Desktop la **muestre**) + una
  línea con seed y tiempo.
- **GenerateCard** en la vista Serve: cuando el modelo servido es de imagen, en vez del
  mini-chat aparece un panel de generación (prompt, negative prompt, steps, presets de tamaño,
  seed con botón aleatorio, **preview** de la imagen y badge de tiempo). El selector de modelo
  agrupa por modalidad y el panel MCP lista también `generate_image`. Documentado en
  [docs/IMAGE.md](docs/IMAGE.md).
- **Modo Serve / MCP**: además de benchmarkear, InferBench puede **servir** un modelo
  cuantizado de forma **residente** y exponerlo a cualquier app por **MCP** (Model Context
  Protocol). Reusa la tubería existente (hardware → optimizador → descarga GGUF → arranque del
  motor): elige la cuantización óptima para tu hardware, arranca el motor y enruta la
  inferencia. v1 soporta el motor `llamacpp` (nativo) y un solo modelo a la vez.
- **Vista Serve** en la app: elige modelo (o "recomendar para mi hardware") con cuantización
  **Auto (óptimo)**, sírvelo viendo fase/progreso hasta `ready`, pruébalo en un mini-chat y
  copia el snippet de **Conectar por MCP** para Claude Desktop / Cursor.
- **Endpoints REST `/api/serve/*`**: `load` (arranca el motor en background, no bloquea),
  `status`, `chat` (proxy de chat) y `unload` (libera VRAM).
- **Servidor MCP `inferbench`** con dos transportes que comparten una sola definición de
  tools: **HTTP** montado bajo `/mcp` en el backend (`http://localhost:7777/mcp`) y **stdio**
  vía el flag `--mcp` del sidecar (`inferbench-backend.exe --mcp`) para Claude Desktop /
  Cursor. Tools: `list_models`, `recommend_models`, `get_hardware`, `serve_model`,
  `serve_status`, `chat`, `stop_model`. Documentado en [docs/MCP.md](docs/MCP.md).
- **Modos / Features** en Ajustes: toggles para **Benchmark** y **Serve / MCP** (ambos ON por
  defecto, persistidos en `localStorage`); el sidebar oculta los ítems del modo desactivado.
  Es una sola app unificada — nunca se pueden desactivar los dos a la vez.
- **Exportar el historial** a **CSV y JSON** desde la vista Historial.
- **Arranque de un solo click** desde el escritorio: instalador one-click por usuario (sin
  UAC), instancia única, reuso de un backend sano en el `:7777` y cierre que se lleva el
  árbol entero del sidecar. Log del sidecar en `%APPDATA%\InferBench\logs\backend.log`.
- **Identidad de marca Fervon** (tema forja) en la app y en la landing.
- **Export a lookspan**: cada run manda también el **texto** del prompt, no solo su id.
- **[Roadmap de comunidad](docs/COMMUNITY-ROADMAP.md)** con las mejoras priorizadas.

### Cambiado
- **El binario que se distribuye se construye desde `uv.lock`** y con Python 3.11 fijo, igual
  que CI. Antes el release resolvía dependencias libres: CI validaba unas versiones y el
  instalador se empaquetaba con otras que nadie había probado. El release **corre la suite
  antes de empaquetar**, así que ya no se puede publicar una rama rota.
- **CI en los tres sistemas** (Linux, macOS, Windows). Se distribuía para tres y se probaba
  en uno; ahí estaba escondido el fallo de macOS.
- **Soporte del SDK `mcp` 2.x** (se retira el techo `mcp<2`), compatible con 1.x.
- **Docker deja de penalizar el arranque**: la disponibilidad del daemon se cachea y el
  estado de todos los motores sale de una sola llamada. `/api/health` **703 → 2,8 ms** y
  `/api/engines` **1815 → 35 ms** con Docker levantado.
- **Escaneo de GGUFs locales de 6,8 s a 30 ms** cacheando la metadata leída del fichero.

### Corregido
- **InferBench no arrancaba ningún benchmark en macOS**: `psutil.cpu_freq` no existe como
  atributo en macOS y tumbaba la detección de hardware entera — y con ella el benchmark, el
  dashboard y el listado de compatibilidad. Llevaba ahí desde siempre.
- **La app empaquetada perdía TODO el historial al cerrarse**: la base de datos caía en el
  directorio temporal que PyInstaller crea y borra en cada arranque. Ahora vive en
  `%APPDATA%\InferBench\`.
- **Al instalador le faltaban ficheros de datos**: las dos imágenes de visión y el texto de
  contexto largo no se empaquetaban, así que **3 de los prompts estaban rotos** en la app
  instalada.
- **Si el backend se caía, la app se quedaba "offline" para siempre**: ahora lo relanza con
  backoff y avisa con un diálogo claro si se agota.
- **Runs fantasma**: un benchmark interrumpido se quedaba "en curso" en el Historial sin
  forma de pararlo. Se reconcilian al arrancar (estado nuevo `interrupted`) y `/stop` cierra
  la fila colgada en vez de devolver 404.
- **Los GGUF de visión de disco no se podían lanzar y fallaban en silencio**: el motor
  arrancaba con `--mmproj` mientras el gate descartaba el prompt de imagen, y el run
  terminaba sin resultados ni error. Además, los ficheros `mmproj-*.gguf` salían en el
  listado como si fueran modelos ejecutables.
- **El handshake MCP anunciaba la versión del SDK** (`v1.27.2`) como si fuera la de
  InferBench, que es el número que se ve en el cliente.
- **La UI mentía sobre el estado de los motores**: `stablediffusion` se anunciaba como "no
  implementado" pese a estar instalado y funcionando, el chip de Docker salía vacío y las
  etiquetas de estado no estaban traducidas.
- **Un motor Docker que no cabe se rechaza en 5 s en vez de esperar 600**, comparando la VRAM
  que pide el modelo en fp16 contra la realmente disponible.
- El **LLM-judge** troceaba un número fuera de rango y lo convertía en una nota falsa.
- **KV cache vacío** en el export CSV y en la comparación de runs.
- Los mensajes del backend que ve el usuario están **todos en inglés** (contrato verificado
  por test sobre el AST, sin excepciones pendientes).
- Revisión exhaustiva de **UI** y **backend** con jueces adversariales: fuga del intervalo de
  polling en Serve, estado `disk` que faltaba en el icono de compatibilidad, RAM pico ausente
  en Historial, fuga del tope de runners en los sweeps, offload MoE recalculado con el quant
  equivocado (riesgo de OOM real), errores que desaparecían del panel en vivo, y confusión
  entre tags distintos del mismo modelo base en Ollama.

### Seguridad
- El detalle de Ollama **ya no filtra la ruta absoluta** del usuario.
- Landing: `astro` 6.4.4 → 6.4.8, que cierra un SSRF y un XSS.

## [0.1.1] - 2026-06-05

### Añadido
- **UI bilingüe ES/EN** con autodetección de idioma y selector manual.
- **Screenshots estáticos** en el README como fallback del GIF de demo.

### Seguridad
- **Verificación de checksum SHA-256** de los binarios descargados: se compara contra el
  `digest` que publica la API de GitHub (un mismatch borra el fichero y aborta; si la
  release no expone digest, se registra el hash calculado). Cierra el item de checksum del
  roadmap de hardening.

### Corregido
- `/api/keys` devuelve **503** con mensaje claro si el keyring del SO no está disponible
  (antes era un 500 opaco en un arranque en frío de Windows).
- El fallo de Docker al pedir logs se registra en vez de tragarse en silencio.

## [0.1.0] - 2026-06-03

### Añadido
- **Catálogo de 124 modelos** (antes 15), todos verificados contra HuggingFace: visión
  (Qwen2-VL, Qwen2.5-VL, MiniCPM-V), código (Code Llama, CodeGemma, StarCoder2, Yi-Coder…),
  reasoning (QwQ, DeepScaleR, Sky-T1…), MoE y muchas familias más.
- **Tooling de catálogo** en `backend/scripts/` (`verify_models.py`, `merge_models.py`):
  verifica el repo GGUF, deriva el `file_template` real y valida contra el schema.
- **Compresión de KV-cache explicada**: 5 presets con qué hace / en qué afecta / qué
  permite, y tabla de los **modelos más potentes que caben con cada compresión**
  (`GET /api/optimize/by-compression`).
- **Evaluación de calidad en 3 modos**: scorer offline basado en referencia (default, sin
  GPU/API), LLM-judge con el motor local, y LLM-judge por API externa.
- `GET /api/optimize/recommendations` — modelos más potentes ejecutables en tu hardware.
- Suite de tests `pytest` (compat, optimizer, lector GGUF, scorer, seguridad) y CI en
  GitHub Actions (lint + tests backend, build frontend).

### Cambiado
- **Rendimiento**: `detect_hardware()` cacheado → el listado de compatibilidad pasó de
  ~87 ms a ~4 ms para 124 modelos.
- La cuenta de **parámetros** de GGUFs locales se calcula desde la metadata real
  (independiente del quant), no estimando por tamaño de archivo.

### Seguridad
- Defensa contra **DNS-rebinding**: la API local valida la cabecera `Host` (solo loopback).
- Descarga de binarios restringida a **hosts de GitHub** (anti redirect malicioso).

### Corregido
- Los badges de estado del Historial ya no se desbordan sobre el panel de comparación.

Primera versión pública: auto-bootstrap (binario + modelo + motor + benchmark), modo
nativo sin Docker para llama.cpp, detección de hardware, optimizador, sweep multi-quant,
comparación de runs, SSE en vivo y persistencia SQLite.

# Instrucciones para agentes en este proyecto

## Antes de tocar nada
- Lee `PROJECT_BRIEF.md` para la visión, fórmulas de compatibilidad y schemas de optimización por motor.
- `README.md` tiene el inventario actual: motores soportados, endpoints, layout de cachés y estado real de cada feature.
- Los hitos M1–M9 están todos implementados (ver tabla en README). Esto es mantenimiento y extensión, no greenfield.

## Lo que NO debes hacer (load-bearing)

### Schemas de optimización son por motor, no uniformes
Cada motor tiene su propio set de flags. `llama.cpp` usa `-ctk`, `-ctv`, `--n-cpu-moe`, `-fa`, `--n-gpu-layers`. vLLM usa otros. APIs cloud (OpenAI, Anthropic, OpenRouter, NVIDIA) sólo admiten parámetros de sampling — no optimización local. Está en `PROJECT_BRIEF.md`, sección "Schema de optimizaciones POR MOTOR". No intentes unificar.

### No simules motores
El prototipo del artefacto inicial usaba datos fake. **El proyecto local NO debe simular**: si un motor no está disponible o falla, devuelve error claro al frontend. No inventes TTFT, tok/s, ni VRAM. Único mock aceptable: tests unitarios.

### No bloquees el event loop
FastAPI es async. Las descargas (binarios GitHub, GGUF de HF), spawn de subprocesos y operaciones Docker se hacen sin bloquear — patrón ya establecido en `core/binary_manager.py`, `core/model_manager.py`, `core/native_runtime.py`. Replica ese patrón.

### Un motor cada vez, y siempre se sabe cómo acabó (load-bearing)
- Los motores locales comparten GPU: benchmark, calidad y Serve se excluyen con `native_runtime.in_use()` / `engine_in_use()` y responden `409`. Quien arranca o para un motor sin estar midiendo pasa `outsider=True` (o `guard=` en Docker): el `409` se comprueba antes de descargar, y al terminar la descarga puede haber una medición. Un modelo ya servido en otro motor impide medir (`served_elsewhere()`). Si añades algo que cargue un modelo, pasa por ahí: dos cargas a la vez falsean las dos medidas.
- Una run termina en `done`, `error`, `cancelled` o `interrupted`, y el motivo va en `benchmark_runs.error`. NO vuelvas a guardar `done` pase lo que pase.
- Las URLs a motores usan `127.0.0.1`, nunca `localhost`: en Windows `localhost` prueba antes IPv6 y suma unos 250 ms al TTFT de cada conexión nueva (medido).
- Un motor solo se reutiliza si coinciden fichero, proyector y opciones pedidas.

### Las versiones de llama.cpp no hablan el mismo dialecto
Los binarios se publican en prereleases `bNNNNN` y las nuevas cambiaron `--mlock`/`--no-mmap` por `--load-mode`. Usa `native_runtime.memory_flags()`, que se lo pregunta al binario. NO escribas esos flags a mano.

### El sidecar se relanza a sí mismo
En la app instalada `sys.executable` no es Python: el scorer de código relanza el binario con `--sandbox-exec`, que atiende `pyi_sandbox_hook.py` antes de que arranque nada más. Lo que el código de un modelo pueda importar tiene que estar en `_STDLIB_SANDBOX` (`pyinstaller.spec`).

### Secretos
API keys de cloud (OpenAI/Anthropic/etc.) van por `keyring` (ya es dependencia). No las metas a SQLite ni a archivos de config en plano: lo que se guarda de un request excluye `core.benchmark.SECRETOS`.

### No satures la GPU del display (load-bearing)
vLLM/SGLang/TGI pre-asignan `fracción · VRAM_total`. En un equipo de UNA GPU que también pinta la pantalla, pedir demasiado **ahoga al compositor → cortes de vídeo y cuelgues** (pasó de verdad). Por eso:
- `hardware.safe_gpu_fraction()` calcula el tope desde la VRAM **libre** menos una **reserva de display** (`gpu_display_reserve_gb`, por defecto `max(2GB, 25%)`, ajustable con env `INFERBENCH_GPU_RESERVE_GB`).
- **Cada motor Docker aplica este tope SIEMPRE** en su `build_command`/`build_environment` (vLLM `--gpu-memory-utilization`, SGLang `--mem-fraction-static`, TGI `CUDA_MEMORY_FRACTION`), con `min(lo_pedido, lo_seguro)`. NO dejes que usen su default (~0.9). NO quites el cap.
- `base._start_docker` tiene un **guard**: si no cabe nada de forma segura, lanza error claro en vez de arrancar. Nunca lo bypasees arrancando contenedores GPU a mano sin pasar por el motor.

### El registro de módulos es estático y la guarda decide por petición (load-bearing)
`backend/modules/registry.py` es una tabla con imports normales. NO lo conviertas en descubrimiento dinámico (`importlib`, recorrer la carpeta): PyInstaller solo sigue imports estáticos y la app instalada arrancaría sin rutas. Los routers se montan al importar `main.py` (hay tests con `TestClient(app)` sin `with`), y si un módulo está apagado lo decide la guarda de `main.py` en cada petición: NO montes ni desmontes routers en caliente. El estado vive en la tabla `module_state` del SQLite para que el arnés lo aísle con `INFERBENCH_DB_PATH`; NO lo muevas a un fichero en `%APPDATA%`. Un módulo en uso (`busy`) no se apaga. Todo router nuevo de `api/` necesita su entrada en `MODULES`: lo exige `tests/test_modules.py`. Detalle en `docs/MODULES.md`.

## Convenciones

### Python (`backend/`)
- Python 3.11+, `uv` para venv y deps (no pip/poetry directos).
- `ruff` + `black`, línea 100 (configurado en `pyproject.toml`).
- Type hints en funciones públicas. Pydantic models para entradas/salidas de la API (no dicts sueltos).
- `loguru` para logging, nunca `print()`.
- Pytest + pytest-asyncio instalados. Hay una suite amplia en `backend/tests/` (cubren `compat`, `optimizer`, `quality`, `gguf_reader`, `multimodal`, `security`, `api`, `gpu_safety`, `keys`, `lookspan`, `multipart`, `speculative`, `benchmark_rigor`, `serve`, `mcp`, `image_serve`, `db_path`, `runs_huerfanas`, `aislamiento_bd`, `modules`, `fiabilidad`, `motores_robustos`, `descargas_robustas`, `instalacion_binarios`, `calidad_robusta`, `planificador_moe`, `modelos_actuales`, `hf_hub`, `equipos`, `bateria_experta` y `bench_clientes`); corre `pytest` antes de tocar `core/`. Al añadir features amplía la cobertura de `core/compat.py` y `core/optimizer.py`.

### El arnés NO puede tocar la base de datos real (load-bearing)
`backend/tests/conftest.py` fija `INFERBENCH_DB_PATH` a un fichero desechable **antes de
importar `db`**, porque `db.DB_PATH` y `db._engine` se resuelven al importar el módulo: una
fixture que los parchee después llega tarde para lo que corra antes (un `TestClient` a nivel
de módulo se construye antes que cualquier fixture de función). **NO muevas ese `os.environ`
después del `import db`, ni lo sustituyas por un `monkeypatch`.** Hay una aserción de sesión
que falla la suite entera si el arnés apunta a la BD real, y un `pytest_sessionfinish` que
compara la BD del usuario byte a byte al terminar.

Esto viene de un incidente medido (2026-08-13): `with TestClient(app)` arranca el lifespan,
el lifespan llama a `reconcile_orphan_runs()`, y ese `UPDATE` llegó a correr contra
`backend/data/inferbench.sqlite` — 135 de 137 filas del Historial del usuario marcadas
`interrupted`, 98 de ellas terminadas por completo. Ojo con `test_serve.py` y
`test_image_serve.py`, que construyen `TestClient(app)` a nivel de módulo.

### Frontend (`frontend/`)
- JSX, no TypeScript (decisión deliberada del MVP — no migres sin hablarlo).
- Componentes funcionales con hooks, Tailwind para estilos (no CSS modules).
- **Lee `docs/FRONTEND.md` antes de tocar la interfaz**: mapa de páginas, capas, patrones, accesibilidad y vocabulario. Una función nueva se coloca por lo que la persona quiere hacer, no por la tecnología.
- `fetch` solo en `src/api/client.js` y SSE solo en `src/api/streams.js`. Las páginas leen con los hooks de `src/state/`.
- Todo texto va en `src/i18n/strings/` en español e inglés; todo color, por token. Hay tests que lo exigen.
- No hay ESLint/Prettier configurados en este momento; mantente consistente con el estilo existente.

## Arquitectura (resumen)

```
Electron (React + Vite + Tailwind)
  └─ HTTP REST + SSE ─→ FastAPI :7777
                          ├─ core/hardware.py        detección CPU/RAM/GPU
                          ├─ core/binary_manager.py  descarga releases GitHub
                          ├─ core/model_manager.py   descarga GGUF de HF
                          ├─ core/native_runtime.py  subprocess wrapper
                          ├─ core/docker_mgr.py      Docker SDK wrapper
                          ├─ core/compat.py          ¿cabe X en mi hardware?
                          ├─ core/optimizer.py       config óptima por hw+modelo+motor
                          ├─ core/benchmark.py       runner + SSE events
                          ├─ modules/                registro de módulos + estado (Ajustes → Funciones)
                          ├─ core/bench/             prompts, scorers, sandbox de código, clientes de streaming, juez LLM y espera del motor
                          └─ engines/                Engine ABC + impls (llamacpp ✅, resto stub)
                              │
                              └─→ llama-server (nativo) o contenedor Docker
                                     │
                                     └─→ GGUF cache en %APPDATA%\InferBench\models\
```

El flujo estrella es **auto-bootstrap**: 1 click en la UI dispara descarga de binario + descarga de GGUF + arranque del motor + benchmark + persistencia. Cada paso emite eventos SSE; el frontend los convierte en progreso en `state/benchmark.jsx`.

### Cachés (no se redescargan; respeta sus rutas)
- Binarios: `%APPDATA%\InferBench\binaries\<engine>\`
- Modelos GGUF: `%APPDATA%\InferBench\models\<repo>\<file>.gguf`
- SQLite: `backend/data/inferbench.sqlite` en desarrollo; `%APPDATA%\InferBench\inferbench.sqlite` en la app instalada (runs, resultados y estado de módulos)
- Logs de motores nativos: `%APPDATA%\InferBench\logs\<engine>.log`

## Comandos

### Backend (desde `backend/`, PowerShell en Windows)
```powershell
uv venv --python 3.11
.venv\Scripts\activate
uv pip install -e ".[dev]"
uvicorn main:app --reload --port 7777
```

Lint / formato / tests (cuando existan):
```powershell
ruff check .
ruff format .            # o: black .
pytest                   # suite completa
pytest path\to\test_file.py::test_name   # un test concreto
```

### Frontend (desde `frontend/`)
```powershell
npm install
npm run electron:dev     # Vite + Electron en paralelo (recomendado)
npm run dev              # sólo Vite en :5173 (debug del navegador)
```

### Todo junto (desde la raíz)
```powershell
npm run dev              # backend + frontend con concurrently
```

### Empaquetado
```powershell
scripts\build-sidecar.ps1     # PyInstaller del backend → frontend/electron/sidecar/
cd frontend && npm run electron:build
```
Salida en `frontend/release/`.

## Endpoints clave
Ver `README.md` para la tabla completa. Los SSE viven en `/api/engines/{id}/install`, `/api/benchmark/{run_id}/stream`. El runner devuelve `run_id` síncronamente; el stream va aparte.

## Ya implementado (no son pendientes)
- **Catálogo de 256 modelos** verificados contra HF (251 de texto + 5 de imagen por difusión). Para ampliarlo usa `backend/scripts/verify_models.py CANDIDATOS.json > nuevos.json`, `merge_models.py nuevos.json` y `enrich_dates.py` (con `GITHUB_TOKEN`, o GitHub corta a las 60 consultas; verifican repo GGUF, derivan `file_template` real y validan contra el schema; si el repo no trae Q4_K_M, la ficha sale de `hf_hub.read` con `files` y `sizes`). NO añadas modelos a mano sin verificar.
- **Cualquier modelo de Hugging Face** (`core/hf_hub.py` busca y lee; `core/hf_store.py` guarda en la tabla `hf_models`): se convierte en un `Model` con id `hf:organización--modelo` y `source="hf"`, así que benchmark, Serve y optimizer no los distinguen. `load_models()` es SOLO el catálogo (recomendaciones, «el más grande que cabe»); `all_models()` y `get_model()` incluyen los guardados. Si `hf_gguf.files`/`sizes` están, mandan sobre `file_template` y las fórmulas: usa `model_manager.quant_published()` y `optimizer.model_quants()`, NO montes el nombre del fichero a mano. Los nombres vienen de terceros: `_segura()` descarta los que saldrían de la carpeta de modelos, NO la quites. El catálogo es para cualquier persona y equipo: NO dejes fuera un modelo porque no quepa en la máquina en la que trabajas.
- **Cuenta de parámetros** de GGUFs locales se lee de la metadata (`core/gguf_reader.py::estimate_param_count`), no del tamaño de archivo.
- **KV-cache exacta** (`core/compat.py::kv_per_token_mb_f16`): `2·n_layer·n_head_kv·head_dim·2B`, captura GQA/MQA. El catálogo trae `n_head_kv`/`head_dim` (poblados por `scripts/enrich_arch.py` leyendo el header GGUF vía Range). En los modelos con `kv_bytes` (`gguf_reader.kv_bytes_per_token`, sacado de la cabecera) manda ese valor: los híbridos solo guardan KV en algunas capas (MEDIDO en Qwen3.5-0.8B: 384 MiB a 32k, y la fórmula de arriba daba más del triple). Si faltan dims, cae a la heurística `0.5·(params/7)^0.7`. NO reintroduzcas la heurística en `optimizer.py`: usa `compat.kv_per_token_mb_f16`.
- **llama.cpp se actualiza solo cuando un modelo lo pide**: `Model.min_llamacpp` es la build con la que se hizo su GGUF, y benchmark y Serve llaman a `binary_manager.llamacpp_ready(build)` antes de arrancar. NO lo actualices en cada arranque: cambiar de motor entre dos mediciones las hace menos comparables.
- **Razonamiento**: `bench/prompts.py::NO_THINKING` se lo desactiva a los motores locales en las mediciones y en el chat de Serve (UI y MCP) (MEDIDO: Qwen3-8B y Qwen3.5 gastaban en razonar los 128 tokens de la pregunta y la respuesta llegaba vacía, nota 0). En las APIs no hay un modo común: se suma `API_THINKING_TOKENS` al tope. Las apps conectadas directamente al endpoint del motor deciden ellas.
- **OpenAI y Anthropic rechazan con 400 el muestreo de fábrica de la app** (`FIXED_SAMPLING`): solo se manda lo que el usuario cambie. OpenAI usa `max_completion_tokens`.
- **Recomendaciones**: dentro de cada veredicto van primero los modelos del último año (`models_catalog.recent_since`, según `Model.released`) y luego por tamaño. Solo por tamaño las encabezaban modelos de 2024.
- **Plan de arranque por run** (`optimizer.plan_launch`, que usan el benchmark Y Serve; por debajo, `plan_llamacpp_run` o `ngl_for_context`): se llama con el motor anterior ya parado, porque planifica contra la VRAM libre. El ctx y `ngl` se calculan para el quant REAL que se ejecuta y la KV efectiva (kvCacheK/V + `nkvo`=KV en RAM), NO para el quant que el optimizer elegiría. NO uses `optimal.context_len`/`optimal.flags['ngl']` directamente en el arranque (causaba OOM al correr un quant ≠ óptimo). La KV cuantizada (`-ctk/-ctv` ≠ f16) **fuerza `-fa on`** (llama.cpp lo exige). Los flags del arranque se construyen una sola vez (base optimizer + overrides de engine_opts, sin duplicar). El contexto AUTOMÁTICO de un denso cuyos pesos no caben en la VRAM se queda en `DENSE_PARTIAL_CONTEXT` si así entran más capas (`_acotar_contexto_denso`, también en la ficha): llenar la RAM de KV expulsaba capas (MEDIDO: 6,6 → 12 tok/s). NO lo apliques al contexto pedido a mano, a los MoE, a la KV en RAM ni a `compat.compute_max_context`, que dice el máximo que CABE. Aparte, `plan_launch` recorta el contexto automático a la RAM LIBRE (`_acotar_contexto_a_la_ram`, sin bajar de `DENSE_PARTIAL_CONTEXT`), y `mlock`/`noMmap` solo van por defecto si el modelo entra entero en la gráfica: con un juego abierto, 11 GB fijados en RAM no llegaban a cargar.
- **Cualquier equipo** (`core/hardware.py`): `gpus` lleva las NVIDIA (NVML) y las AMD e Intel dedicadas (registro de Windows, sysfs en Linux); las integradas se descartan por `MIN_DEDICATED_GB`. `llamacpp_accelerator()` decide la versión de llama.cpp y sd.cpp: CUDA, Vulkan o CPU. Varias gráficas de la misma marca SUMAN (`total_vram_gb`, `usable_vram_gb`) para los motores que reparten el modelo; vLLM, SGLang, TGI y sd.cpp van en una (`SINGLE_GPU_ENGINES`), así que pasa SIEMPRE el motor a `HardwareSnapshot.from_hardware(hw, engine)`. Sin NVIDIA la VRAM libre la dice `llama-server --list-devices` (`binary_manager.llamacpp_devices()`). VERIFICADO con una RTX 3070 detectada como AMD y llama.cpp por Vulkan; Linux con CUDA y varias gráficas solo tienen pruebas unitarias.
- **Veredictos contra `usable_vram_gb`, arranques contra la VRAM libre**: `HardwareSnapshot.from_hardware` descuenta la reserva de pantalla; solo `plan_launch` pide la tarjeta entera (`reserve_display=False`), porque ya la acota con lo medido. NO des un veredicto con `primary_vram_gb`: prometía «ok» a modelos que arrancaban con capas fuera de la GPU.
- **`detect_hardware()` cacheado** (`lru_cache`) — no lo "des-cachees"; el listado de compat depende de que sea instantáneo.
- **Rigor estadístico del benchmark (load-bearing)** en `core/benchmark.py::_run_one`: por cada prompt se descarta **1 pasada de warmup** (solo motores locales; en APIs cloud costaría tokens) y se MIDEN `MEASURE_ITERS` pasadas (3 por defecto, env `INFERBENCH_BENCH_ITERS`). Las métricas son la **mediana** de esas muestras + su **desviación** (`tps_std`/`ttft_std`/`n_samples`). El decode/prefill tok/s sale de los **timings internos del motor** (`_stream_openai_chat` emite el evento `timings` con `predicted_per_second`/`prompt_per_second`); fallback a medición de cliente solo si el motor no los expone. NO vuelvas a una sola muestra ni a cronometrar el decode desde el cliente cuando haya timings del motor. A llama.cpp se le pide `cache_prompt: false`: el warmup deja el prompt en su caché y las pasadas medidas solo procesaban un token (MEDIDO: 180 tok/s de prefill donde hay miles). NO lo quites. La calidad se evalúa UNA vez (sobre la 1ª muestra) para no triplicar el coste del code-exec. Las columnas nuevas se migran en `db.py::_migrate` (aditivo, idempotente).
- **Evaluación de calidad** en 3 modos (`core/benchmark.py`): scorer offline basado en referencia (default, sin GPU/API), LLM-judge `self` y `api`. El default DEBE seguir funcionando en cualquier ordenador.
- **Visión multimodal real** (`llamacpp` nativo): los modelos con tag `vision` declaran su `mmproj` en `hf_gguf.mmproj`; `model_manager.ensure_mmproj` lo descarga, el bootstrap arranca llama-server con `--mmproj` y los prompts `vision-*` mandan imágenes reales (`data/vision_*.png`, generadas por `scripts/make_vision_test.py`) por la API OpenAI-vision. El gating de `run()` omite prompts con imagen en modelos no-visión. NO mandes imágenes sin mmproj cargado.
- **Scorers verificables (política: TODO prompt lleva uno)** en `core/benchmark.py`. Hay un test que lo exige (`test_every_prompt_has_a_verifiable_scorer`). No añadas prompts puntuados solo por F1 de tokens.
  - `_quality_checks`: `Prompt.checks` = comprobaciones PONDERADAS, el scorer por defecto de todo prompt que no ejecute código. Ocho tipos: `any` (grupo de sinónimos), `number` (número completo + `near` para verificar la ASIGNACIÓN), `order` (secuencia exigida), `regex` (formato exacto, con `^` anclando por línea), `absent` (señuelos y alucinaciones: resta), `answer` (respuesta FINAL bajo una clave, `Q1: 42`; manda la última línea; el criterio está en `core/bench/answers.py`, y aflojarlo o apretarlo exige su caso en `test_bateria_experta.py`), `json` (valor en `path`, comparando datos y tipos) y `count` (nº de apariciones, con `min` ≥ 1 para no premiar el silencio). `raw: true` mira mayúsculas y tildes: el texto normalizado no las tiene. Nota = fracción del peso superada, y el evento SSE `quality` lleva `failed` con las etiquetas de lo que falló (la nota es auditable). **Regla que no puedes quitar:** si no pasa NINGUNA comprobación positiva, la nota es 0 — si no, el silencio cobraba todos los `absent` (una respuesta vacía sacaba 62,5 en `unanswerable`).
  - `Prompt.difficulty` (easy/medium/hard/expert) y `Prompt.version`. **Sube `version` al cambiar enunciado o baremo**: se persiste en `benchmark_results.prompt_version` junto con `scorer`. Sin eso, comparar notas entre runs es inválido — MEDIDO: el historial guardaba respuestas a "recomiéndame 3 libros" y a "lista los planetas" ambas como `prompt_id='chat'`, indistinguibles.
  - `_quality_keywords`: checklist simple (`Prompt.keywords`), se mantiene por compatibilidad pero **no lo uses en prompts nuevos**: solo sabe preguntar "¿aparece esta palabra?" y eso deja pasar respuestas incorrectas (MEDIDO en el historial: 5 de 38 notas perfectas de `chat` tenían los planetas desordenados; "250" contaba dentro de "2500").
  - `_quality_code` (async): `Prompt.code_tests` = aserciones que se EJECUTAN contra el código del modelo en subproceso aislado (`python -I`, cwd temporal, timeout) **dentro de un SANDBOX** (`core/bench/code_exec.py`, `_SANDBOX_PREAMBLE`: rlimits en POSIX, red deshabilitada, syscalls destructivas de `os` neutralizadas, imports peligrosos bloqueados, `open` restringido al cwd). Nota = % de casos que pasan. **ACTIVADO por defecto** (gating vía `code_exec_enabled()`); se desactiva con `INFERBENCH_CODE_EXEC=0` y entonces el prompt de código se OMITE (estado honesto), no se puntúa 0 (un 0 falso se confundía con un fallo del modelo). NO reintroduzcas el gate viejo `INFERBENCH_NO_CODE_EXEC` ni el opt-in que devolvía 0 silencioso. Scorer de `code`.
  - El LLM-judge solo aplica a prompts SIN scorer verificable (no ve la imagen ni ejecuta el código).
  - `Prompt.context_file`: antepone un texto largo de `data/` al prompt (test de contexto largo / needle-in-haystack). `_prompt_user_text` lo resuelve para ambos formatos de body. El haystack (`scripts/make_context_test.py`) lleva TRES códigos —dos anulados antes y el válido pasada la mitad— y 7 registros `INCIDENT` entre 120 que dicen "no notable incidents": recuperar ya no es casar una cadena.
  - **La nota sale de la primera pasada**; el calentamiento y las demás se cortan en `SPEED_PASS_TOKENS`, porque solo miden velocidad.
  - **Tramo `expert`** (29 prompts): `tests/test_bateria_experta.py` RECALCULA cada solución sin leerla del baremo. Si cambias un enunciado, cambia también su `sol_*`: así se cazó un acertijo con dos soluciones que habría suspendido a modelos que acertaban. Un prompt nuevo del tramo necesita su `sol_*` (o respuesta escrita), su fallo típico en `MALAS` y, si es de código, solución buena y variantes con fallo. Los datos salen de `make_context_test.py` y `make_vision_test.py`; no los edites a mano.
  - **Cómo se valida la propia batería** (no solo los modelos): `tests/test_checks_scorer.py` exige que una respuesta MODELO de cada prompt saque 100 y que el fallo típico se quede ≤60 — un baremo que nadie puede aprobar está tan roto como uno que aprueba cualquier cosa. Y `scripts/audit_scoring.py` (solo lectura sobre la BD) re-puntúa el historial y reporta niveles/techo/suelo por prompt: si un prompt solo produce dos notas o el 40% saca 100, ha dejado de ordenar modelos.
- **APIs cloud**: OpenAI/OpenRouter/NVIDIA van por `/v1/chat/completions` (`core/bench/clients.py::_stream_openai_chat`, auth `Bearer`). **Anthropic NO es OpenAI-compatible**: usa `_stream_anthropic_chat` (`/v1/messages`, `x-api-key` + `anthropic-version`, `system` como campo aparte, eventos SSE `content_block_delta`). El dispatch está en `_run_one` por `self.req.engine`. Verificados E2E: llamacpp (nativo), ollama (daemon), vllm (Docker+GPU); sglang/tgi comparten el bootstrap Docker de vllm.
- **Speculative decoding (DFLASH/EAGLE)** en vLLM/SGLang: engine_opts `specMethod`+`specDraftModel`(+`specNumTokens`) → en vLLM `--speculative-config` (JSON) + `--attention-backend flash_attn` si es dflash; en SGLang `--speculative-algorithm/--speculative-draft-model-path/--speculative-num-draft-tokens`. NO es un motor — es una opción de aceleración. Sintaxis de los docs oficiales; NO E2E-testeado (los modelos DFLASH son 27B+ y no caben en 8GB; vLLM necesita una build con soporte, SGLang es la ruta oficial). Los motores Docker montan un caché HF persistente (`base.build_volumes`) para no re-descargar el modelo cada run.
- **Export a lookspan** (`core/lookspan.py`, opt-in vía env `LOOKSPAN_ENDPOINT`): `_run_and_persist` exporta cada run como un trace (span raíz `custom` + un `llm_call` por prompt, con TTFT/tps/VRAM/calidad reales en `attributes`). POST `{spans, source:"inferbench", sentAt}` a `…/api/ingest` (mismo contrato que el exporter de AGENT-OS; `framework:"inferbench"` no se valida contra el enum). Fire-and-forget: un fallo de red se loguea y se traga, NUNCA rompe el benchmark. Verificado E2E contra lookspan real. inferbench es servicio hoja: NO importa nada de lookspan (REST puro, repos desacoplados).

## Pendientes documentados
La sección "Pendientes / siguientes pasos" del README es la fuente — incluye API keys vía `keyring`, flags extra de tuning de llama.cpp (`cache-reuse`, `--prio-batch`), soporte MoE multi-parte para auto-descarga, y extender la visión a motores Docker / API (hoy corre en `llamacpp` nativo).

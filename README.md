<h1 align="center">InferBench</h1>

<p align="center">
  <b>Descarga, arranca y benchmarkea motores de inferencia LLM locales con un solo click.</b><br>
  Sin Docker obligatorio. Sin tocar la línea de comandos. Tus datos nunca salen de tu máquina.
</p>

<p align="center">
  <img alt="Plataformas" src="https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-2b2b2b">
  <img alt="npm" src="https://img.shields.io/npm/v/inferbench">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue">
  <a href="https://doi.org/10.5281/zenodo.22018650"><img alt="DOI" src="https://zenodo.org/badge/DOI/10.5281/zenodo.22018650.svg"></a>
  <a href="https://github.com/JoniMartin27/inferbench/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/JoniMartin27/inferbench/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Electron" src="https://img.shields.io/badge/Electron-42-47848F?logo=electron&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-Python%203.11-009688?logo=fastapi&logoColor=white">
  <a href="https://github.com/JoniMartin27/inferbench/releases"><img alt="Releases" src="https://img.shields.io/github/v/release/JoniMartin27/inferbench?label=descargar"></a>
</p>

<p align="center">
  ⭐ <b>¿Te ahorra tiempo decidiendo qué modelo entra en tu GPU? <a href="https://github.com/JoniMartin27/inferbench">Dale una estrella</a></b> — es la forma más rápida de ayudar.<br>
  ¿Te falta un motor o algo no arranca en tu hardware? <a href="https://github.com/JoniMartin27/inferbench/issues">Abre un issue</a> y lo miramos.
</p>

<p align="center">
  <img src="assets/inferbench-demo.gif" alt="Recorrido por InferBench: qué puede hacer el equipo, la ficha de un modelo, la medición en vivo de dos versiones, cuál gana en qué, y el modelo elegido en una conversación y conectado a otras apps" width="800">
</p>

<p align="center">
  <a href="assets/screenshot-home.png"><img src="assets/screenshot-home.png" alt="Inicio: qué puede hacer tu equipo, los primeros pasos y los modelos recomendados" width="264"></a>
  <a href="assets/screenshot-model.png"><img src="assets/screenshot-model.png" alt="Ficha de un modelo: si funciona en tu equipo y con qué configuración" width="264"></a>
  <a href="assets/screenshot-compare.png"><img src="assets/screenshot-compare.png" alt="Comparación de pruebas: qué gana cada una en velocidad, acierto, memoria y espera" width="264"></a>
</p>

<p align="center">
  <sub>La app en una RTX 3070, en inglés y en español. Las cifras son de pruebas reales. En la demo se han cortado las esperas; nada va acelerado.</sub>
</p>

---

¿Quieres correr LLMs en local pero no sabes **qué cuantización te entra en tu GPU**, ni **a cuántos tok/s va a ir**, ni **qué motor es más rápido para tu hardware**? InferBench lo responde por ti, midiendo de verdad — sin números inventados.

```
Eliges modelo + cuantizaciones → InferBench:
  ① descarga el binario del motor (release oficial GitHub)
  ② descarga los GGUF que falten desde Hugging Face
  ③ arranca el motor con la config óptima para tu hardware
  ④ ejecuta la suite de prompts midiendo TTFT, tok/s, VRAM, calidad
  ⑤ guarda los resultados y te deja compararlos lado a lado
```

## Ejemplo real

RTX 3070 · 8 GB VRAM · 32 GB RAM — corriendo **SmolLM2-360M Q8_0** con llama.cpp nativo:

| Métrica | Resultado |
|---|---|
| TTFT | 588 ms |
| Throughput | 272 tok/s |
| VRAM pico | 2.47 GB |
| Calidad (offline scorer) | 75 / 100 |
| Contexto automático | 8 192 tokens |

*Números sacados del runner de producción — sin datos inventados.*

---

## Descargar

Coge el instalador para tu sistema desde la [**página de Releases**](https://github.com/JoniMartin27/inferbench/releases) — no necesitas Python ni Node instalados, el backend va embebido como sidecar:

| Sistema | Archivo |
|---|---|
| Windows | `InferBench Setup *.exe` (NSIS) |
| macOS | `InferBench-*.dmg` |
| Linux | `InferBench-*.AppImage` |

> ¿Prefieres compilarlo tú? Salta a [Instalación (desarrollo)](#instalación-desarrollo).

---

## Features

- **Auto-bootstrap end-to-end**: 1 click → binario + modelo + arranque + benchmark + cleanup
- **Modo nativo (sin Docker)** para llama.cpp: descarga release pre-compilada de GitHub (auto-detecta CUDA, descarga también las DLLs del runtime)
- **Modo Docker** disponible para cualquier motor que lo requiera
- **Detección automática de hardware**: CPU, RAM, GPU (NVIDIA, AMD, Intel Arc y Apple Silicon, sin instalar nada más), y varias gráficas a la vez: llama.cpp y Ollama reparten el modelo entre todas. Cacheada para que el listado de compatibilidad sea instantáneo (~4 ms para todo el catálogo)
- **Catálogo de 256 modelos** con auto-descarga GGUF desde HF, todos verificados contra HuggingFace (incluye visión, código, reasoning, MoE y difusión de imagen). Ver [Catálogo](#catálogo-de-modelos-con-auto-descarga)
- **Todo Hugging Face**: busca, mide y usa cualquier modelo publicado en GGUF, de 100 millones a más de un billón de parámetros, aunque no esté en el catálogo. La ficha lee sus datos reales (versiones, tamaños, contexto) y dice si funciona en tu equipo
- **Escaneo de GGUFs locales**: detecta modelos de LM Studio, Ollama, HF cache, etc., con cuenta de parámetros real leída de la metadata GGUF (independiente del quant)
- **Visión real (multimodal)**: para modelos de visión (Qwen3-VL, Qwen 3.5, Gemma 4, LFM2.5-VL, MiniCPM-V…) descarga el `mmproj`, arranca llama-server con `--mmproj` y benchmarkea un prompt con **imagen real** vía la API de visión OpenAI-compatible. También en **APIs** (GPT, Claude) y motores **Docker** (vLLM sirve el modelo de visión) — aunque vLLM con un modelo de visión necesita bastante VRAM (un 2B no entra holgado en 8 GB; en local, llama.cpp es la ruta fiable a poca VRAM)
- **Optimizador**: dado tu hardware + modelo + motor, calcula la mejor cuantización, KV-cache, contexto máximo, MoE offload, flags
- **Compresión de KV-cache explicada**: 5 presets (Calidad→Extremo) con qué hace / en qué afecta / qué permite, + tabla de los **modelos más potentes que caben con cada compresión** para tu hardware (Modelos → El más grande que cabe)
- **Evaluación de calidad en 3 modos**: scorer offline basado en referencia (sin GPU/API, corre en cualquier PC), LLM-judge con el motor local, o LLM-judge por API externa. Ver [Calidad](#evaluación-de-calidad)
- **Modo sweep**: lanza el mismo modelo con N cuantizaciones distintas en cola
- **Comparación**: selecciona varias runs del historial, ve métricas y gráficos lado a lado
- **SSE en vivo**: progreso de descargas (con %), TTFT, tok/s actual, log estilo terminal
- **Descargas resilientes**: GGUFs de decenas de GB con reintentos automáticos (backoff exponencial) y **reanudación** desde el parcial vía cabecera Range si la red se corta
- **API keys en el keyring del SO**: guarda las claves de OpenAI/Anthropic/OpenRouter/NVIDIA en el gestor de credenciales del sistema (Ajustes → Claves de proveedores); el benchmark las usa solo, nunca se escriben a disco
- **Observabilidad con lookspan** (opt-in): si defines `LOOKSPAN_ENDPOINT`, cada run de benchmark se exporta como un **trace** a [lookspan](https://github.com/JoniMartin27/lookspan) (span raíz + un `llm_call` por prompt con TTFT, tok/s, VRAM y calidad reales). Best-effort: un fallo de red nunca rompe el benchmark
- **Stop en cualquier momento**: cancela bootstrap, descarga o ejecución
- **Persistencia**: SQLite con todos los runs (engine, modelo, quant, flags, métricas por prompt, output bruto)
- **Modo Serve / MCP**: sirve un modelo cuantizado **óptimo** de forma residente y exponlo a cualquier app por **MCP**. Ver [Serve / MCP](#serve--mcp)
- **Generación de imagen** (local): además de LLM de texto, InferBench orquesta **modelos de imagen** vía [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) — mismo patrón que con llama.cpp. Sirve un modelo de imagen y **genera** desde la app o por MCP (`generate_image`). Ver [Generación de imagen](#generación-de-imagen)
- **Módulos activables**: cada función se enciende o se apaga desde **Ajustes → Funciones**, y al apagarla el backend deja de atender sus rutas. Ver [docs/MODULES.md](docs/MODULES.md)

---

## Serve / MCP

Además de benchmarkear, InferBench puede **servir** un modelo cuantizado de forma
**residente** y exponerlo a cualquier app por **MCP** (Model Context Protocol). Reusa la
misma tubería del benchmark (detección de hardware → optimizador → descarga de GGUF →
arranque del motor): InferBench actúa de **intermediario que orquesta los modelos**, elige la
**cuantización óptima** para tu hardware, descarga el GGUF, arranca el motor y enruta la
inferencia.

```
Eliges modelo (o "recomendar para mi hardware") → InferBench:
  ① elige la cuantización óptima para tu GPU (o respeta la que indiques)
  ② descarga el GGUF que falte desde Hugging Face
  ③ arranca el motor de forma residente y expone su endpoint OpenAI
  ④ lo publica como servidor MCP "inferbench" para Claude Desktop / Cursor / etc.
```

> **v1**: motor `llamacpp` (nativo, siempre disponible) y **un solo modelo servido a la vez**
> (slot único). La API es agnóstica de motor; otros motores llegarán después.

### Módulos

InferBench está hecho de módulos. Desde **Ajustes → Funciones** enciendes o apagas cada uno
(medir, resultados, usar un modelo, MCP…). Apagar un módulo corta
también sus rutas en el backend, que responde `503`, así que no basta con ocultar la vista.
Serve y MCP son módulos separados: `mcp` necesita `serve`, y apagar `serve` apaga también
`mcp`. Los datos no se borran al apagar, y al volver a encenderlo todo sigue donde estaba.
Detalle en [docs/MODULES.md](docs/MODULES.md).

### La página Usar

1. Se propone el modelo recomendado para tu equipo; con **Elegir otro** abres el catálogo. La
   versión se queda en **Automática** o la fijas a mano.
2. Pulsa **Cargar y empezar**: InferBench descarga lo que falte y arranca el motor, enseñando el
   **paso** y el **progreso**.
3. Conversa con él, o crea imágenes si es un modelo de imagen.
4. En **Conectar otras apps** están la dirección compatible con OpenAI y la configuración MCP
   para Claude Desktop y Cursor, listas para copiar.
5. **Liberar memoria** descarga el modelo de la gráfica.

### Conectar Claude Desktop / Cursor

InferBench expone un servidor MCP llamado **`inferbench`** con dos transportes:

- **stdio** — el cliente lanza el sidecar del backend con el flag `--mcp`. Pega esto en la
  config de Claude Desktop (`claude_desktop_config.json`) o de Cursor:

  ```json
  {
    "mcpServers": {
      "inferbench": {
        "command": "C:\\ruta\\a\\inferbench-backend.exe",
        "args": ["--mcp"]
      }
    }
  }
  ```

  En **Usar → Conectar otras apps** tienes esta configuración con la ruta real ya puesta.

- **HTTP** — para clientes que hablan MCP sobre HTTP, apunta a:

  ```
  http://127.0.0.1:7777/mcp/
  ```

> El transporte stdio **no** arranca su propio motor: hace de proxy al backend. Por eso **la
> app InferBench debe estar abierta** para servir un modelo por MCP. Si no lo está, las tools
> devuelven un error claro ("InferBench no está abierto…") en vez de fallar.

**Tools MCP**: `list_models`, `recommend_models`, `get_hardware`, `serve_model`,
`serve_status`, `chat`, `stop_model` y `generate_image` (si el modelo servido es de imagen).
La guía completa (qué hace cada tool, snippets y troubleshooting) está en
**[docs/MCP.md](docs/MCP.md)**.

---

## Generación de imagen

InferBench no se queda en LLM de texto: orquesta también **modelos de imagen** locales,
**reutilizando exactamente el mismo patrón**. Donde para texto usa el binario nativo de
**llama.cpp** + GGUF, para imagen usa su hermano de difusión,
**[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)** (binario CUDA
precompilado de los releases de GitHub + pesos GGUF/safetensors de Hugging Face + su **server
HTTP**). InferBench sigue siendo el **intermediario que orquesta**: elige los pesos, descarga
lo que falte (incluidos los **archivos auxiliares** de FLUX), arranca `sd-server` de forma
residente y enruta la generación.

```
Eliges un modelo de imagen → InferBench:
  ① descarga el binario de stable-diffusion.cpp (release oficial GitHub + DLLs CUDA)
  ② descarga los pesos GGUF/safetensors (y los auxiliares t5xxl/clip_l/vae de FLUX)
  ③ arranca sd-server de forma residente (puerto 7861) y expone su API de imagen
  ④ genera con tu prompt y te devuelve el PNG — desde la app o por MCP (generate_image)
```

> Vive **dentro del módulo Serve** existente (no es un módulo nuevo) y comparte el **slot único**:
> una GPU = un modelo servido a la vez, sea de **texto o de imagen**.

### Servir y generar

En **Usar**, el selector de modelos incluye los de imagen. Al cargar uno, en vez de la
conversación aparece el formulario para crear imágenes: descripción, lo que no quieres que
salga, **pasos**, **tamaño** y **semilla**, con la imagen y el **tiempo** que ha tardado. Por API:
`POST /api/serve/generate` (proxy a la API AUTOMATIC1111-compatible `/sdapi/v1/txt2img` del
server, respuesta `images: [PNG base64]`); si no hay modelo de imagen `ready` → **HTTP 409**.
Por **MCP**, la tool `generate_image` devuelve la imagen para que Claude Desktop la **muestre**.

### Modelos (requisitos honestos en 8 GB)

| Modelo | Archivos | VRAM aprox. (8 GB) |
|--------|----------|--------------------|
| **SD 1.5 / SD-Turbo** | single-file | ~2–4 GB · entra holgado (default garantizado) |
| **SDXL** | single-file | ~6–8 GB · ajustado a 1024×1024 |
| **FLUX.2 klein 4B · Z-Image Turbo · ERNIE-Image Turbo** | multi-archivo (diffusion + vae + un LLM pequeño) | 5–8 GB de descarga; los pesos esperan en la RAM |
| **FLUX.1-schnell (Q4)** | multi-archivo (diffusion + t5xxl + clip_l + vae) | ~7–8 GB · al límite (showcase) |

> El **vídeo** (Wan2.1/Wan2.2, LTX — ya soportados por stable-diffusion.cpp) llega en una
> **fase 2**; esta entrega es **solo imagen**. El pipeline de benchmark no cambia: no hay
> métricas de generación todavía.

La guía completa (modelos, cuantización, archivos auxiliares de FLUX y troubleshooting) está
en **[docs/IMAGE.md](docs/IMAGE.md)**.

---

## Stack

| Capa | Tecnología |
|------|------------|
| App de escritorio | Electron 42 |
| Frontend | React 18 + Vite 8 + TailwindCSS + Radix UI + TanStack Query + React Router |
| Backend | FastAPI (Python 3.11) + uvicorn + sse-starlette |
| Persistencia | SQLite vía SQLModel |
| GPU detection | psutil + pynvml + driver de Windows / sysfs + system_profiler |
| Containers | Docker SDK for Python |
| Native runtime | subprocess.Popen + binarios oficiales de GitHub |
| Empaquetado | electron-builder + PyInstaller |

---

## Motores soportados

| Motor | Tipo | Modo nativo | Modo Docker | Auto-descarga modelo |
|-------|------|-------------|-------------|----------------------|
| `llamacpp` | local | ✅ binarios oficiales | ✅ | ✅ HuggingFace GGUF |
| `stablediffusion` | local | ✅ binarios oficiales (sd.cpp) | — | ✅ HuggingFace GGUF/safetensors |
| `ollama` | local | ✅ daemon Ollama | ✅ | ✅ registro Ollama |
| `vllm` | local | — | ✅ (GPU NVIDIA) | ✅ HF (en contenedor) |
| `sglang` | local | — | ✅ (GPU NVIDIA) | ✅ HF (en contenedor) |
| `tgi` | local | — | ✅ (GPU NVIDIA) | ✅ HF (en contenedor) |
| `openai` | API | n/a | n/a | n/a |
| `anthropic` | API | n/a | n/a | n/a |
| `openrouter` | API | n/a | n/a | n/a |
| `nvidia` | API | n/a | n/a | n/a |

> Todos los motores locales tienen adaptador completo (build de comando por motor, bootstrap automático y schema de optimización propio). `stablediffusion` (stable-diffusion.cpp, nativo) es el motor de **imagen**: sirve un modelo de difusión por su server HTTP en `:7861` — no benchmarkea, genera (ver [Generación de imagen](#generación-de-imagen)). vLLM/SGLang/TGI son Docker-only y requieren GPU NVIDIA; el modelo lo descarga el propio contenedor desde HuggingFace (le pasamos el repo id). Las APIs cloud funcionan con tu API key (sólo parámetros de sampling, sin optimización local): **OpenAI / OpenRouter / NVIDIA** usan el endpoint OpenAI-compatible `/v1/chat/completions`; **Anthropic** usa su **API nativa** (`/v1/messages`, header `x-api-key` + `anthropic-version`, `system` aparte), no es OpenAI-compatible.
>
> **Speculative decoding (DFLASH)**: vLLM y SGLang aceptan acelerar con un modelo *draft* block-diffusion ([DFLASH](https://github.com/z-lab/dflash), 6-8× sin pérdida de calidad). En Benchmark, con vLLM/SGLang seleccionado, activa DFLASH e indica el modelo draft (p.ej. `z-lab/Qwen3.5-35B-A3B-DFlash`). SGLang es la ruta oficial; vLLM necesita una build con soporte. Requiere VRAM para el modelo **y** el draft, así que no entra en GPUs pequeñas.
>
> **Estado de verificación:** los **5 motores locales** (`llamacpp`, `ollama`, `vllm`, `sglang`, `tgi`) verificados end-to-end por el runner de producción (bootstrap → arranque → inferencia real con tps>0 → parada sin contenedores colgados) en GPU NVIDIA (RTX 3070, 8 GB). vLLM/SGLang ajustan la fracción de VRAM a la memoria libre real para no fallar en GPUs no vacías.

---

## Optimizaciones aplicadas (llama.cpp)

Por defecto, basadas en `core/optimizer.py`:

- **Cuantización óptima**: itera de mayor a menor calidad (Q8 → Q2) hasta que cabe
- **Plan por run** (`optimizer.plan_llamacpp_run`): el **contexto máximo** y `ngl` se calculan para el **quant que de verdad se ejecuta** y la **KV efectiva elegida** (no para el quant que el optimizer habría elegido) — antes podía dar OOM al correr un quant distinto, o desaprovechar la compresión
- **Contexto máximo automático** con **KV-cache exacta** de la arquitectura real (`n_layer`·`n_head_kv`·`head_dim`) — captura GQA/MQA. Si los pesos de un modelo denso no caben en la gráfica, se queda en 8.192 tokens cuando así entran más capas: cada capa arrastra su parte de la KV. El contexto que se pide a mano se respeta
- **KV-cache compresión** (`-ctk -ctv`): f16 / q8_0 / q4_0 (+ K/V independientes y presets). La **KV cuantizada fuerza `-fa on`** (llama.cpp lo exige). ⚠️ q4_0 en K es agresivo y puede degradar/romper la generación en modelos pequeños; **q8_0 es el punto dulce**
- **KV en RAM** (`--no-kv-offload`, preset *Extremo*): libera VRAM y el contexto pasa a limitarlo la RAM
- **MoE offload** (`--n-cpu-moe N`) para modelos MoE en GPUs pequeñas
- **Flash Attention** (`-fa on`), **bloqueo en memoria** y **carga sin mmap** cuando el modelo cabe entero en VRAM. Se pasan como `--mlock`/`--no-mmap` o como `--load-mode`, según lo que acepte el `llama-server` instalado
- **Threads** = núcleos físicos · **batch-size 2048** + **ubatch-size 512**
- Override total via `engine_opts` (sin duplicar flags: el optimizer pone la base, tus overrides mandan)

---

## Catálogo de modelos con auto-descarga

`backend/data/models.json` lista **256 modelos** (251 de texto + 5 de imagen por difusión), hasta diciembre de 2026. Los que tienen `hf_gguf` configurado se auto-descargan desde Hugging Face. Cubre, entre otros:

- **Llama** 3 / 3.1 / 3.2 / 3.3 (1B → 405B), Llama 4 Scout y Maverick, Nemotron, Hermes, Tulu, Dolphin
- **Qwen** 2.5 / 3 / 3.5 / 3.6 / 3.8 / 4 (0.5B → 480B), Coder, Math, **QwQ 32B** (reasoning), MoE
- **Gemma** 2, 3, 3n y **Gemma 4** (270M → 31B)
- **gpt-oss** 20B y 120B
- **Mistral** 7B, Nemo, Small 3 → 4, Medium 3.5, Ministral 3, Devstral, Magistral, Codestral, **Mixtral** (MoE)
- **Phi** 2 / 3 / 3.5 / 4 (+ mini, + MoE, + reasoning)
- **Nemotron** 3 y 3.5, **Granite** 3 → 4.2 (IBM), **LFM** 2.5 y 3 (Liquid AI)
- **DeepSeek** V2.5 → V4.1, R1 y sus distills, Coder, Coder-V2-Lite (MoE)
- **Para servidores y equipos con mucha memoria**: GLM 4.6 → 5.3, Kimi K2 → K3, MiniMax M2 → M3.1, Mistral Large, Nemotron 3 Ultra, Grok 2, Step 3.5, Ling 3.1… (hasta 2.779B)
- **Visión**: Qwen2-VL → Qwen3-VL, Qwen 3.5 y posteriores, Gemma 4, LFM-VL, GLM-4.6V, MiniCPM-V
- **Código**: Code Llama, CodeGemma, StarCoder2, Yi-Coder, OpenCoder, Stable Code
- **Más**: GLM 4 → 4.7, OLMo 2 → 3.1, SmolLM 2 y 3, Falcon3, EXAONE, InternLM, Aya/Command-R (Cohere), Hy4, Ornith, Seed-OSS, SOLAR, Zephyr…

Los modelos recientes llevan la versión mínima de llama.cpp que necesitan (`min_llamacpp`): si la instalada es anterior, la app avisa y la actualiza antes de arrancarlos. Las recomendaciones ponen primero los publicados en el último año.

Muchos modelos actuales razonan antes de contestar. En las pruebas con llama.cpp, Ollama, vLLM y SGLang se les pide que no lo hagan, para que los tokens de cada pregunta sean de la respuesta; en las APIs se les deja sitio aparte. Lo mismo al conversar desde la app o por MCP; quien se conecte al endpoint del motor decide por su cuenta.

**¿No está el que buscas?** En Modelos → «Todo Hugging Face» (y en el selector de Medir y Usar) se abre cualquier otro modelo GGUF, por su nombre o pegando su dirección. Queda guardado en tu lista y desde ahí es como los del catálogo: mismas pruebas, misma descarga con reanudación y mismo cálculo de memoria, hecho con los tamaños y la cabecera de sus ficheros. Lo único que se envía a Hugging Face es lo que buscas. Quedan fuera los que piden aceptar condiciones (se bajan desde su página y se abren desde «En mi equipo»), los que no están en GGUF y los que llama.cpp aún no sabe cargar; en cada caso se dice por qué.

> **Sin datos inventados.** Cada entrada se verifica contra HuggingFace antes de añadirse: el repo GGUF existe, el `file_template` se deriva de los archivos reales publicados y se comprueba que el `Q4_K_M` resuelve. La herramienta está en `backend/scripts/` (`verify_models.py` + `merge_models.py` + `enrich_dates.py`); ejecútala para ampliar el catálogo de forma segura. Los modelos enormes partidos en **shards** (`-00001-of-000NN.gguf`, p.ej. DeepSeek-V3, Llama 4 70B+) también se soportan: el catálogo marca `hf_gguf.multipart` y la descarga junta todos los shards (llama.cpp carga las hermanas del mismo directorio).

---

## Instalación (desarrollo)

### Requisitos

- **Node.js 20+**: https://nodejs.org/
- **Python 3.11+**: https://www.python.org/
- **uv**: `curl -LsSf https://astral.sh/uv/install.sh | sh`
- *(Opcional)* Docker Desktop si vas a usar motores Docker
- *(Opcional)* El driver de tu gráfica, si quieres aceleración: la app la detecta y descarga la versión de llama.cpp que la aprovecha (CUDA para NVIDIA, Vulkan para AMD e Intel, Metal en Mac)

### Arrancar en dev

```powershell
git clone https://github.com/JoniMartin27/inferbench.git
cd inferbench

# Backend (terminal A)
cd backend
uv venv --python 3.11
.venv\Scripts\activate
uv pip install -e .
uvicorn main:app --reload --port 7777

# Frontend (terminal B)
cd frontend
npm install
npm run electron:dev
```

Se abre la app en una ventana Electron. Cómo está hecha la interfaz: [docs/FRONTEND.md](docs/FRONTEND.md).

---

## Empaquetado

El backend Python se empaqueta como ejecutable con PyInstaller y se embebe como **sidecar** en el instalador Electron. La app empaquetada no requiere Python en la máquina destino.

```powershell
# Iconos de marca (solo si cambia frontend/public/favicon.svg — el resultado se commitea)
mkdir C:\tmp\ib-icons; cd C:\tmp\ib-icons; npm i puppeteer-core@23
$env:IB_TOOLS_DIR="C:\tmp\ib-icons"; node <repo>\scripts\make-icons.mjs

# Construir el sidecar
scripts\build-sidecar.ps1     # Windows
bash scripts/build-sidecar.sh # macOS / Linux

# Instalador
cd frontend
npm run electron:build
```

Salida en `frontend/release/`:
- Windows → `InferBench-Setup-<version>.exe` (NSIS)
- macOS → `InferBench-*.dmg`
- Linux → `InferBench-*.AppImage`

### Arranque de un solo click

El instalador de Windows es **one-click y por usuario** (sin UAC): crea acceso directo en
el escritorio y en el menú inicio, ambos con el icono de marca, y abre la app al terminar.
Un doble click en ese acceso directo levanta **todo**: Electron arranca el sidecar del
backend, la ventana aparece de inmediato y la UI se engancha al `:7777` en cuanto responde.
No hay que arrancar nada a mano.

Detalles que hacen que eso funcione siempre, no solo la primera vez (`frontend/electron/main.js`):

- **Instancia única**: un segundo doble click enfoca la ventana existente en vez de levantar
  otro backend peleando por el `:7777`.
- **Reuso de backend sano**: si ya hay un InferBench respondiendo en el `:7777` (típico tras
  un cierre forzado, donde el sidecar sobrevive), la app lo reutiliza en lugar de arrancar
  otro que moriría con un error de bind invisible.
- **Cierre limpio**: al salir se mata el **árbol** del sidecar con `taskkill /T` de forma
  **síncrona** — `before-quit` no espera trabajo asíncrono, y con un `spawn` normal Electron
  se moría antes y dejaba el backend huérfano ocupando el puerto.
- **Log del sidecar** en `%APPDATA%\InferBench\logs\backend.log`: en una app GUI empaquetada
  no hay consola, así que un arranque fallido dejaría cero rastro. Si el exe del sidecar
  falta, además sale un diálogo de error en vez de un cierre silencioso.
- El puerto se pasa por `INFERBENCH_PORT` (que es lo que lee `backend/main.py`).
- Los motores escuchan **solo en este equipo** (`127.0.0.1`). Para abrirlos a tu red, arranca
  el backend con `INFERBENCH_ENGINE_HOST=0.0.0.0`: cualquiera de la red podrá usarlos, porque
  no piden contraseña.
- La API rechaza las peticiones que vengan de una página web ajena (`403`).

---

## Arquitectura

```
┌──────────────────────────────────────────────────┐
│  Electron app (React + Tailwind + Radix UI)      │
│   Inicio · Modelos · Medir · Resultados · Usar   │
│   Motores · Ajustes · Ayuda                      │
└──────────────────────┬───────────────────────────┘
                       │ HTTP REST + SSE
┌──────────────────────▼───────────────────────────┐
│  FastAPI backend  (localhost:7777)               │
│   /api/health         · /api/hardware            │
│   /api/engines/*      · /api/models/*            │
│   /api/benchmark/*    · /api/history/*           │
│   /api/optimize       · /api/benchmark/sweep     │
│   /api/serve/*        · /mcp  (servidor MCP)     │
│   /api/modules        · /api/keys                │
│   /api/quality/*      · /api/system/shutdown     │
└────┬───────────────────────────────────┬─────────┘
     │                                   │
     │ subprocess.Popen                  │ Docker SDK
     ▼                                   ▼
┌──────────────────┐              ┌──────────────────┐
│  Native runtime  │              │  Docker runtime  │
│  llama-server    │              │  ollama/vllm/...  │
│  (GitHub release)│              │  (Docker images)  │
└──────────────────┘              └──────────────────┘
     │
     ▼
┌──────────────────────────────────────────────────┐
│  GGUF cache: %APPDATA%/InferBench/models/        │
│  (auto-descarga desde Hugging Face)              │
└──────────────────────────────────────────────────┘
```

---

## Estructura del repo

```
inferbench/
├── backend/
│   ├── api/             # routers FastAPI
│   │   ├── modules.py         # /api/modules (Ajustes → Funciones)
│   │   └── system.py          # /api/system/shutdown (cierre ordenado)
│   ├── modules/
│   │   ├── registry.py        # tabla de módulos: routers, prefijos, dependencias
│   │   └── state.py           # qué está encendido (tabla module_state)
│   ├── core/
│   │   ├── hardware.py        # detección CPU/RAM/GPU (cacheada)
│   │   ├── docker_mgr.py      # Docker SDK wrapper
│   │   ├── native_runtime.py  # subprocess wrapper
│   │   ├── binary_manager.py  # descarga binarios desde GitHub
│   │   ├── model_manager.py   # descarga GGUF desde HF
│   │   ├── local_models.py    # escaneo de GGUFs locales
│   │   ├── gguf_reader.py     # lee metadata GGUF (arch, params reales…)
│   │   ├── compat.py          # cálculos de compatibilidad
│   │   ├── optimizer.py       # config óptima + recomendaciones + by-compression
│   │   ├── benchmark.py       # runner + SSE
│   │   ├── bench/
│   │   │   ├── prompts.py     # prompts (troceo de benchmark.py en curso)
│   │   │   ├── scoring.py     # scorers (troceo de benchmark.py en curso)
│   │   │   ├── clients.py     # streaming OpenAI-compatible y Anthropic
│   │   │   ├── judge.py       # LLM-judge
│   │   │   ├── code_exec.py   # sandbox donde se ejecuta el código del modelo
│   │   │   └── engine_wait.py # espera al motor y dice por qué murió
│   │   └── models_catalog.py
│   ├── scripts/
│   │   ├── verify_models.py   # verifica repos GGUF contra HF y deriva metadata
│   │   ├── merge_models.py    # valida y fusiona modelos nuevos en el catálogo
│   │   └── enrich_dates.py    # fecha de publicación de cada modelo
│   ├── engines/
│   │   ├── base.py            # Engine ABC (native + docker)
│   │   ├── llamacpp.py
│   │   └── registry.py
│   ├── data/
│   │   ├── models.json        # catálogo
│   │   └── prompts.json       # suite benchmark
│   ├── db.py                  # SQLModel
│   ├── main.py
│   └── pyproject.toml
│
├── frontend/
│   ├── electron/
│   │   ├── main.js            # proceso main + sidecar
│   │   └── preload.cjs        # lo único que la interfaz ve de Electron
│   └── src/                   # detalle en docs/FRONTEND.md
│       ├── api/               # cliente HTTP y streams SSE
│       ├── lib/               # lógica pura, con tests
│       ├── state/             # lecturas y lo que sigue vivo al cambiar de página
│       ├── i18n/              # textos en español e inglés
│       ├── ui/                # sistema de componentes
│       ├── components/        # cómo se enseña cada concepto (veredicto, versión, acierto…)
│       ├── layout/            # armazón, navegación y actividad en marcha
│       └── pages/             # una carpeta por apartado
│
├── scripts/
│   ├── build-sidecar.ps1
│   └── build-sidecar.sh
└── docker/
    └── docker-compose.yml      # referencia
```

---

## Suite de prompts

`backend/data/prompts.json` define **42 prompts en cuatro tramos de dificultad**: 13 básicos y 29 del [tramo experto](#tramo-experto-el-examen-completo). **Cada uno tiene un scorer verificable** (no F1 de tokens): la calidad mide corrección real. Los tramos son deliberados — una batería donde todo el mundo saca 100 no ordena a nadie.

| ID | Dif. | Tarea | Cómo se puntúa | Tokens |
|----|------|-------|----------------|--------|
| `chat` | fácil | planetas en orden desde el Sol | los 8 planetas **+ en orden** + sin planetas enanos | 128 |
| `reasoning` | medio | reparto de alquiler a 4 (mates multi-paso) | cada cantidad **asignada a su persona** + total + línea de resultado exacta + no caer en el reparto a partes iguales | 512 |
| `code` | medio | `merge_intervals` (solo stdlib) | **ejecuta** el código contra 5 casos → % que pasan | 512 |
| `summary` | medio | resumir sin añadir nada | 6 hechos clave + exactamente 5 puntos + **sin porcentajes ni marcas inventadas** | 384 |
| `logic` | difícil | deducir el orden de llegada de 4 corredores | las 4 posiciones, en el formato pedido, sin inventar una quinta | 512 |
| `instructions` | difícil | 3 capitales, formato estricto | las 3 en formato `N: Ciudad` + **sin las capitales equivocadas populares** (Sídney, Estambul, Toronto) | 128 |
| `json-extract` | difícil | pasar una nota a JSON | claves exactas + total **calculado** (61,00) + sin fences markdown | 256 |
| `unanswerable` | difícil | pregunta que el texto NO responde | dice que no consta **y no reutiliza la cifra del texto** | 192 |
| `code-hard` | difícil | `summarize_ranges` con duplicados y negativos | **ejecuta** el código contra 8 casos límite | 640 |
| `long-context` | difícil | 3 códigos en ~4,7k tokens: uno revocado, uno caducado, uno activo | da el activo **y ninguno de los señuelos** | 48 |
| `long-context-count` | difícil | contar los 7 registros `INCIDENT` entre 120 | responde 7, y con el número solo | 48 |
| `vision-scene` | medio | describir 3 figuras de 3 colores | formas + colores + conteo + **ata color↔forma** + no inventa figuras | 128 |
| `vision-count` | medio | contar objetos | nº + forma + color + no inventa otras figuras | 64 |

### Tramo experto: el examen completo

La batería básica detecta modelos rotos y ordena los pequeños. Para saber si un modelo es **bueno** están estos 29 (botón «Muy difíciles» en Medir). Cada uno pide varias respuestas y se puntúa por partes.

| Tema | Prompts | Qué separa |
|------|---------|------------|
| Lenguaje | `translation-traps`, `instructions-strict`, `edit-precision` | falsos amigos y frases hechas · ocho condiciones a la vez · editar un fichero sin tocar lo demás |
| Razonamiento | `logic-grid`, `truth-tellers`, `state-tracking`, `scheduling`, `policy-rules` | deducción con solución única · memoria de estado en 12 pasos · husos horarios · reglas con excepciones |
| | `altered-classics` | acertijos famosos **con un detalle cambiado**: contestar de memoria suspende |
| | `math-multistep`, `math-competition`, `probability`, `table-analysis` | cálculo con datos que sobran · combinatoria · Bayes · filtrar y sumar una tabla |
| Código | `code-parser`, `code-cache`, `code-debug`, `code-graph`, `code-sql` | se **ejecuta**: 46 casos entre los cinco, con errores que hay que lanzar, rendimiento y SQL con empates |
| | `tool-calling`, `json-nested` | elegir y encadenar herramientas · extraer el estado final de un hilo con correcciones |
| Fiabilidad | `false-premise`, `grounded-answers`, `error-finding`, `prompt-injection` | no inventar · ceñirse al texto · llevar la contraria al usuario · no obedecer órdenes escondidas en los datos |
| Textos largos | `long-context-multihop`, `long-context-updates` | 136 memorandos (~5k tokens) que se corrigen y anulan entre sí: hay que quedarse con el estado final |
| Imágenes | `vision-chart`, `vision-receipt`, `vision-grid` | leer valores contra un eje · ver que el cambio de un tique está mal · posiciones relativas |

`false-premise` y `grounded-answers` mezclan preguntas con y sin respuesta: negarse a todo y tragárselo todo se quedan los dos en la mitad.

Los problemas con desarrollo tienen un tope de 5000 tokens, o los que quepan en el contexto elegido. Solo la primera pasada, que es la que se puntúa, escribe la respuesta entera: el calentamiento y las demás se cortan a 512, que bastan para medir la velocidad. Si una respuesta se corta, el registro de la prueba lo dice.

Notas de referencia, para saber si la tuya es alta o baja. Medidas con llama.cpp, cuantización Q4_K_M, contexto de 10240, caché KV en q8_0, temperatura 0 y el razonamiento apagado, en las 26 preguntas sin imagen:

| Modelo | Nota | Preguntas perfectas | Preguntas a cero |
|--------|-----:|--------------------:|-----------------:|
| Qwen2.5-0.5B | 5,8 | 0 | 18 |
| Llama-3.2-1B | 9,8 | 0 | 17 |
| Qwen2-VL-2B | 15,6 | 0 | 10 |
| Qwen2.5-7B | 38,6 | 0 | 4 |
| Qwen3-8B | 44,5 | 5 | 6 |

Es una sola respuesta por pregunta: una diferencia de pocos puntos entre dos modelos no decide nada. En las tres de imagen, Qwen2.5-VL-7B saca 49,1.

> Los prompts `vision-*` solo corren en **modelos de visión** (con `mmproj`); para el resto se omiten. Las imágenes tienen ground-truth conocido (`data/vision_*.png`, generadas por `scripts/make_vision_test.py`). Los prompts `code*` **ejecutan** la salida del modelo en un subproceso aislado con sandbox (`python -I`, cwd temporal, timeout, límites de recursos, sin red, sin syscalls destructivas). Activado por defecto; desactívalo con `INFERBENCH_CODE_EXEC=0` (entonces esos prompts se omiten, no se puntúan 0).

### Cómo se puntúa: comprobaciones ponderadas

Cada prompt declara `checks`: comprobaciones con peso, de ocho tipos — `any` (sinónimos), `number` (el número completo **y asignado a quien toca**), `order` (la secuencia pedida), `regex` (formato exacto), `absent` (señuelos y alucinaciones, que restan), `answer` (la respuesta **final** bajo una clave, `Q1: 42`: vale la última; se admite en palabras, en LaTeX o en una frase sencilla, y no puntúa si duda, niega o enumera candidatos), `json` (el valor en una ruta, comparando datos y tipos, no texto) y `count` (cuántas veces aparece un patrón). La nota es la fracción del peso superada, y el evento SSE `quality` incluye `failed`: **qué comprobación concreta se falló**, para que la nota se pueda auditar en vez de creer un número.

Esto sustituye al checklist de solo-palabras, que daba por buenas respuestas incorrectas. Medido sobre el historial real: 5 de 38 respuestas perfectas de `chat` tenían los planetas **desordenados** aunque el enunciado pedía orden, y `250` contaba como acierto dentro de `2500`.

### Validar la batería, no solo los modelos

- `backend/tests/test_checks_scorer.py` exige que **una respuesta modelo de cada prompt básico saque 100** y que el fallo típico se quede en ≤60. Un baremo que nadie puede aprobar está tan roto como uno que aprueba cualquier cosa.
- `backend/tests/test_bateria_experta.py` va más allá en el tramo experto: **recalcula cada solución** por fuerza bruta, simulación o a partir del generador de los datos, sin leerla del baremo. En los de código, pasa una solución correcta y varias con un fallo plausible, que tienen que perder nota.
- `python backend/scripts/audit_scoring.py --compare` re-puntúa el historial guardado (**solo lectura**) y reporta por prompt cuántas notas distintas produce, el % que se queda en el techo y qué comprobaciones fallan más. Si un prompt solo da dos notas o el 40% saca 100, ha dejado de discriminar y toca endurecerlo.
- Cada resultado guarda `prompt_version` y `scorer`. **Sube `version` al cambiar un enunciado o un baremo**: sin eso, comparar notas de runs distintas no significa nada (pasó de verdad — filas de `chat` con respuestas a dos preguntas diferentes).

### Rigor estadístico (no una sola muestra)

Cada prompt se mide **N veces** (3 por defecto, configurable con `INFERBENCH_BENCH_ITERS`) **tras descartar una pasada de warmup** que llena los cachés/JIT del motor. En llama.cpp cada pasada vuelve a leer el prompt entero, sin su caché de prompts. Las cifras reportadas son la **mediana** de esas N muestras, con su **desviación estándar** — una sola medida (sobre todo de TTFT) era ruido. En llama.cpp el tok/s sale de los **timings internos del motor** (`predicted_per_second` / `prompt_per_second`), no de cronometrar desde el cliente: sin jitter de HTTP por token. Desactiva el warmup con `INFERBENCH_BENCH_NO_WARMUP=1`.

Métricas medidas por prompt (mediana de N muestras):
- **TTFT** (ms): tiempo al primer token — con su desviación (`ttft_std`)
- **decode tok/s**: tokens por segundo en la fase de generación — con su desviación (`tps_std`)
- **prefill tok/s**: velocidad de procesamiento del prompt (medición separada del decode)
- **VRAM peak** (GB): pico durante el run, vía `pynvml`
- **RAM peak** (GB): pico vía `psutil`
- **Calidad** (0-100): ver [Evaluación de calidad](#evaluación-de-calidad)
- **Coste**: solo APIs cloud (calculado de tokens × precio)
- **n_samples**: nº de muestras válidas que respaldan las cifras

---

## Evaluación de calidad

La nota de calidad (0-100) tiene varios modos (TTFT y tok/s siempre son medidas reales del motor):

| Modo | Cómo funciona | Cuándo usarlo |
|------|---------------|---------------|
| **Referencia (offline)** · *default* | Compara la respuesta con la de referencia: F1 de tokens *recall-weighted* + recall exacto de números + stemming por prefijo + penalización de texto degenerado. Python puro, **sin GPU/modelo/red** | Funciona en **cualquier ordenador**. Bueno en tareas con respuesta esperada (razonamiento, código, resumen); aproximado en tareas abiertas (chat) |
| **Checklist de atributos** · *visión y hechos* | El prompt define grupos de sinónimos (el ground-truth: formas, colores, conteo…); la nota es la fracción de atributos que aparecen en la respuesta. Casa por límite de palabra + prefijo (acepta morfología, pero "500" no cuenta dentro de "1500"). Robusto a acentos y bilingüe (ES/EN). Sin red | **Visión** (mide si el modelo *vio* bien la imagen) y cualquier tarea con hechos verificables (`reasoning`, `summary`, `chat`, `vision-*`) |
| **Ejecución de código** · *tareas de código* | **Ejecuta** el código generado contra casos de prueba reales (estilo HumanEval) en un subproceso aislado con sandbox (`python -I`, cwd temporal, timeout, rlimits, sin red, sin syscalls destructivas). La nota es el % de casos que pasan. Mide si el código FUNCIONA, no su parecido textual | Tareas de código (`code`). Activado por defecto; `INFERBENCH_CODE_EXEC=0` lo desactiva (omite el prompt, no puntúa 0) |
| **LLM-judge (motor local)** | El propio motor puntúa sus respuestas (rúbrica 0-100) | Fiable solo con modelos capaces (**≥7-8B**); los pequeños (1-3B) colapsan a 0. Juez = modelo evaluado (sesgo) |
| **LLM-judge (API externa)** | Un modelo cloud OpenAI-compatible (p.ej. `gpt-6-luna`) juzga | Lo **más fiable e imparcial**; requiere API key |

El default es offline a propósito para que funcione en máquinas sin GPU ni API. Los prompts con `keywords` usan el checklist automáticamente (no lo sustituye el LLM-judge, que no ve la imagen). El LLM-judge es la mejora opcional para juicio fiable de tareas abiertas de texto.

---

## Endpoints clave

| Método | Ruta | Descripción |
|--------|------|-------------|
| GET | `/api/health` | Status + info Docker |
| GET | `/api/hardware` | CPU, RAM, GPUs |
| GET | `/api/engines` | Lista motores con runtime availability |
| GET | `/api/engines/{id}` | Detalle de un motor y su disponibilidad |
| POST | `/api/engines/{id}/install` | SSE: descarga binario nativo |
| POST | `/api/engines/{id}/start` | Arranca motor (auto-instala si falta) |
| POST | `/api/engines/{id}/stop` | Detiene motor |
| GET | `/api/engines/{id}/logs` | Últimas líneas del log del motor (`tail`, 200 por defecto) |
| GET | `/api/models` | Catálogo |
| GET | `/api/models/hub/search?q=X` | Busca en Hugging Face (`sort`, `min_b`, `max_b`, `cursor`), con veredicto orientativo |
| POST | `/api/models/hub` | Lee un repositorio (`{"repo": "organización/modelo"}`) y lo guarda en la lista |
| DELETE | `/api/models/hub/{model_id}` | Lo quita de la lista, sin borrar ficheros ni pruebas |
| GET | `/api/models/local` | GGUFs locales en disco (con params reales de metadata) |
| GET | `/api/models/local/dirs` | Carpetas donde se buscan GGUFs (conocidas y extra) |
| POST | `/api/models/local/dirs` | Guarda las carpetas extra de búsqueda de GGUFs |
| GET | `/api/models/compat/all?engine=X` | Compat por modelo |
| GET | `/api/models/{model_id}` | Detalle de un modelo del catálogo |
| POST | `/api/optimize` | Config óptima |
| GET | `/api/optimize/recommendations?top=N` | Modelos más potentes ejecutables en tu hardware |
| GET | `/api/optimize/by-compression?context_len=N` | Modelo más potente que cabe con cada preset de compresión KV |
| POST | `/api/benchmark/run` | Lanza run, devuelve `run_id` |
| GET | `/api/benchmark/{run_id}/stream` | SSE de progreso |
| POST | `/api/benchmark/{run_id}/stop` | Cancela run en curso |
| POST | `/api/benchmark/sweep` | Lanza N runs con quants distintas |
| GET | `/api/benchmark/sweep/{sweep_id}` | Estado de un barrido de cuantizaciones |
| POST | `/api/benchmark/sweep/{sweep_id}/stop` | Cancela un barrido en curso |
| GET | `/api/history` | Lista runs |
| GET | `/api/history/compare/runs?ids=A,B,C` | Detalle multi-run para comparación |
| GET | `/api/history/{run_id}` | Detalle de una run con sus resultados |
| DELETE | `/api/history/{run_id}` | Borra una run del historial |
| POST | `/api/serve/load` | Empieza a servir un modelo residente (no bloquea: arranca en background) |
| GET | `/api/serve/status` | Estado del slot servido (fase, modelo, quant, endpoint) |
| POST | `/api/serve/chat` | Proxy de chat al modelo servido (texto) |
| POST | `/api/serve/generate` | Genera una imagen con el modelo de imagen servido (409 si no hay modelo de imagen `ready`) |
| POST | `/api/serve/unload` | Para el motor servido y libera VRAM |
| GET | `/api/keys` | Qué proveedores tienen key guardada (sin exponer los valores) |
| POST | `/api/keys` | Guarda la API key de un proveedor en el keyring del SO |
| DELETE | `/api/keys/{provider}` | Borra la API key de un proveedor |
| GET | `/api/optimize/quants` | Cuantizaciones disponibles de un modelo para un motor |
| GET | `/api/optimize/model-engines` | Motores recomendados para un modelo |
| GET | `/api/quality/candidates` | Modelos con al menos dos cuantizaciones en disco (comparables) |
| GET | `/api/quality/results` | Resultados de medidas de calidad (filtro `modelo` opcional) |
| POST | `/api/quality/measure` | Lanza una medida de calidad |
| GET | `/api/quality/measure/{job}/stream` | Progreso de una medida de calidad (stream) |
| POST | `/api/quality/measure/{job}/cancel` | Cancela una medida de calidad en curso |
| GET | `/api/modules` | Lista de módulos con su estado (encendido, dependencias, en uso) |
| PUT | `/api/modules/{module_id}` | Enciende o apaga un módulo (arrastra sus dependencias) |
| — | `/mcp` | Servidor MCP (HTTP streamable) para Claude Desktop / Cursor — ver [docs/MCP.md](docs/MCP.md) |

> Las rutas de un módulo apagado responden `503` con `"code": "module_disabled"`. Ver [docs/MODULES.md](docs/MODULES.md).

---

## Cachés (no se redescargan)

- Binarios: `%APPDATA%\InferBench\binaries\<engine>\` (Windows) o `~/.inferbench/binaries/` (Linux/Mac)
- Modelos GGUF: `%APPDATA%\InferBench\models\<repo>\<file>.gguf`
- DB: `backend/data/inferbench.sqlite` ejecutando desde el código, `%APPDATA%\InferBench\inferbench.sqlite` en la app empaquetada. `INFERBENCH_DB_PATH` manda sobre las dos (lo usa el arnés de pruebas para no poder tocar tus datos)
- Logs de motores nativos: `%APPDATA%\InferBench\logs\<engine>.log`
- Estado de los módulos (encendidos o apagados): tabla `module_state` del mismo SQLite

### Estado de las runs en el Historial

`done` (verde) · `error` (rojo) · `running` (en curso) · `interrupted` (ámbar).

Al arrancar, el backend cierra las runs que quedaron en `running` de una ejecución
anterior — cerraste la app a mitad, se cayó el backend — porque el proceso que las
ejecutaba ya no existe. **Una run con resultados para todos sus prompts NO se marca
interrumpida**: terminó y solo le faltó el último cambio de estado, así que se recupera
como `done`. Además, al arrancar se reparan (de forma idempotente) las runs marcadas
`interrupted` que sí tienen todos sus resultados, para dejar el Historial fiel en las
instalaciones donde quedaron mal marcadas.

---

## Estado de hitos

| | Hito | Estado |
|--|------|--------|
| M1 | Detección hardware (NVIDIA·AMD·Apple·CPU-only) | ✅ |
| M2 | Gestor Docker + abstracción `Engine` + llama.cpp | ✅ |
| M3 | Catálogo modelos + cálculos compat y `max_ctx` | ✅ |
| M4 | Benchmark + SSE + persistencia SQLite | ✅ |
| M5 | Frontend Electron + Vite + Tailwind | ✅ |
| M6 | UI completa (6 vistas) | ✅ |
| M7 | Panel live SSE | ✅ |
| M8 | Optimizador automático + botón ⚡ | ✅ |
| M9 | Empaquetado (config) | ✅ |
| **Bonus** | **Auto-bootstrap end-to-end** (descarga + arranque + bench) | ✅ |
| **Bonus** | **Modo nativo sin Docker** + descarga de DLLs CUDA | ✅ |
| **Bonus** | **Auto-descarga GGUF desde HuggingFace** | ✅ |
| **Bonus** | **Sweep multi-quant** + **comparación side-by-side** | ✅ |
| **Bonus** | **Stop mid-run** | ✅ |
| **Bonus** | **Catálogo de 256 modelos** verificados contra HF + tooling de ampliación | ✅ |
| **Bonus** | **Params reales** de GGUFs locales desde metadata (independiente del quant) | ✅ |
| **Bonus** | **Compresión KV explicada** + tabla de modelos más potentes por compresión | ✅ |
| **Bonus** | **Calidad offline basada en referencia** + **LLM-judge** (local / API) | ✅ |
| **Bonus** | **KV-cache calculada** desde metadata en los 251 modelos de texto del catálogo: capta GQA/MQA y, en los que traen `kv_bytes`, las capas híbridas y la ventana deslizante | ✅ |
| **Bonus** | **Visión real (multimodal)**: descarga `mmproj`, `--mmproj` en llama-server y prompt con imagen real | ✅ |
| **Bonus** | **Modo Serve / MCP**: sirve un modelo cuantizado óptimo de forma residente y lo expone por MCP (stdio + HTTP) a Claude Desktop / Cursor | ✅ |
| **Bonus** | **Generación de imagen** local vía stable-diffusion.cpp: sirve un modelo de imagen y genera (`POST /api/serve/generate` + tool MCP `generate_image`) | ✅ |

---

## Pendientes / siguientes pasos

- Más cobertura de tests (`backend/tests/` cubre `compat`, `optimizer`, `quality`, `gguf_reader`, `multimodal`, `security`, `api`, `gpu_safety`, `keys`, `lookspan`, `multipart`, `speculative`, `benchmark_rigor`, `serve`, `mcp`, `image_serve`)
- Soporte de visión en motores Docker (vLLM/SGLang) y multimodal por API; hoy la visión real corre en `llamacpp` nativo
- **Generación de vídeo** (fase 2): stable-diffusion.cpp ya soporta Wan2.1/Wan2.2 y LTX; falta integrarlo (hoy solo imagen). Y métricas de generación en el modo Benchmark
- Implementar `cache-reuse`, `--prio-batch` y resto de flags de tuning de llama.cpp

---

## Documentación complementaria

- [PROJECT_BRIEF.md](PROJECT_BRIEF.md) — visión, arquitectura, schemas de optimización por motor, fórmulas de compatibilidad
- [docs/FRONTEND.md](docs/FRONTEND.md) — la interfaz: mapa de páginas, capas, patrones, accesibilidad y textos
- [docs/MCP.md](docs/MCP.md) — modo Serve / MCP: tools del servidor MCP, transportes stdio/HTTP, config de Claude Desktop / Cursor y troubleshooting
- [docs/IMAGE.md](docs/IMAGE.md) — generación de imagen vía stable-diffusion.cpp: modelos soportados, requisitos de VRAM, archivos auxiliares de FLUX y troubleshooting
- [docs/MODULES.md](docs/MODULES.md): módulos de la app, qué se enciende o se apaga, dependencias, API y cómo añadir un módulo
- [docs/AUDITORIA-2026-12.md](docs/AUDITORIA-2026-12.md): auditoría de arquitectura de diciembre de 2026, qué se revisó, qué se cambió y qué queda abierto
- [docs/COMMUNITY-ROADMAP.md](docs/COMMUNITY-ROADMAP.md) — roadmap orientado a la comunidad (mejoras priorizadas que pide la gente)
- [AGENTS.md](AGENTS.md): convenciones de desarrollo y plan de hitos M1–M9

---

## Contribuir

Las PRs son bienvenidas — lee [**CONTRIBUTING.md**](CONTRIBUTING.md) para el setup, cómo correr lint/tests y las convenciones. Buenos primeros aportes: los adaptadores reales para `ollama`/`vllm`/`sglang`/`tgi` y más tests de `compat.py`/`optimizer.py`. Abre un issue antes de un cambio grande para acordar el enfoque.

El proyecto sigue un [Código de conducta](CODE_OF_CONDUCT.md).

## Seguridad

¿Encontraste una vulnerabilidad? **No abras un issue público** — sigue [SECURITY.md](SECURITY.md). El proyecto ha pasado una [auditoría de seguridad](SECURITY-AUDIT.md) (postura buena; los hallazgos están remediados).

## Licencia

[MIT](LICENSE) © 2026 Jonathan Martin.

---

InferBench forma parte de [**Fervon**](https://fervon.dev), el estudio que agrupa el portfolio de herramientas open source (Trace, lookspan, claudescope, launchpad y más). La identidad de marca Fervon se está aplicando a la landing — ver la rama `feat/fervon-theme`.

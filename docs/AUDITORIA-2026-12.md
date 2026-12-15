# Auditoría de arquitectura — diciembre de 2026

Revisión completa del código con un objetivo: que InferBench deje de ser una pieza única y
pase a estar hecha de módulos que se encienden y se apagan desde un panel.

Este documento recoge qué se miró, qué se encontró, qué se cambió y qué queda abierto.

## Qué se revisó

| Área | Alcance |
|---|---|
| Backend | Imports entre `api/`, `core/` y `engines/`; los 41 endpoints; estado global en memoria; variables de entorno |
| Frontend | Navegación, estado compartido, qué API usa cada vista, almacenamiento local |
| `core/benchmark.py` | Responsabilidades, dependencias internas, quién importa qué, por dónde se puede cortar |
| Entorno | Tests y su aislamiento, empaquetado con PyInstaller, CI, documentación |

## Lo que se encontró

### La forma del monolito

- **La API ya estaba separada por routers** (9 ficheros en `api/`). Lo monolítico era que
  `main.py` los montaba todos siempre, sin una tabla que dijera qué es cada cosa ni de qué
  depende.
- **`core/benchmark.py` tenía 2.053 líneas**, de las que 969 son la clase `BenchmarkRunner`.
  Mezclaba modelos de datos, carga de prompts, scorers, sandbox de código, clientes HTTP,
  juez LLM, arranque de motores y el bucle de medición. Sin ciclos internos: las
  dependencias van en una sola dirección, lo que permite sacarlo por capas.
- **Los «modos» de Ajustes eran solo de interfaz.** Apagar Serve escondía la pestaña, pero el
  backend seguía atendiendo `/api/serve` y `/mcp`.
- **Vistas grandes en el frontend:** `BenchmarkView.jsx` (1.400 líneas) y `ServeView.jsx`
  (855).

### Dependencias entre funciones

| De | A | Tipo |
|---|---|---|
| MCP | Serve, catálogo, hardware | HTTP: las tools llaman a esas rutas |
| Lookspan | Benchmark | `core/lookspan.py` usa `get_prompt` |
| Recomendaciones | Calidad | `api/optimize.py` lee las medidas de `core/perplexity.py` |
| Benchmark y Serve | Mismo motor | Comparten el proceso `llama-server` del puerto 8080 sin un bloqueo común |

### Detalles de la interfaz

- `navigate()` no comprobaba los modos: desde la Guía o el Dashboard se podía abrir una
  vista de un modo apagado.
- La clave `inferbench:modes` estaba declarada en dos ficheros, y `SettingsView.jsx`
  importaba de `App.jsx` en círculo.
- No había ningún test que comprobase que `en.js` y `es.js` tienen las mismas claves.

### Documentación desfasada

- El número de tests declarado (264 en un sitio, 122 en otro) no coincidía con el real.
- La tabla de endpoints del README omitía `/api/keys`, `/api/quality`, los barridos, y
  varias rutas de modelos, motores e historial.
- `PROJECT_BRIEF.md` lista 5 routers de 9 y una ruta de compatibilidad que ya no existe.
- El lint de CI enumeraba las carpetas a mano, así que un paquete nuevo quedaba fuera.

## Lo que se cambió

### 1. Registro de módulos y panel de control

- `backend/modules/`: una tabla con los 10 módulos (3 base, 7 que se pueden apagar), sus
  rutas y sus dependencias, y el estado persistido en SQLite.
- `main.py` monta los routers desde esa tabla y una guarda responde `503` en las rutas de un
  módulo apagado.
- Vista **Módulos** en la app, que sustituye a los dos modos de Ajustes. La preferencia
  anterior se migra sola.
- `navigate()` respeta los módulos; desaparecen la clave duplicada y el import circular.
- 42 tests nuevos en el backend y 9 en el frontend, entre ellos la paridad de traducciones.
- Un barrido de cuantización que termina con una excepción ya no deja el módulo `benchmark`
  marcado como ocupado.

Cómo funciona y cómo añadir un módulo: [MODULES.md](MODULES.md).

### 2. Primer corte de `core/benchmark.py`

- `core/bench/prompts.py`: modelos `Check` y `Prompt`, carga de la batería y construcción
  del cuerpo de la petición.
- `core/bench/scoring.py`: los scorers offline.
- `core/benchmark.py` baja de 2.053 a 1.651 líneas y reexporta los nombres movidos, así que
  nada de lo que lo importa cambia. El código se movió literal: se comparó función a función
  contra la versión anterior.

### 3. Documentación

- Este documento y `MODULES.md`.
- README, `docs/MCP.md`, `CONTRIBUTING.md` y `CHANGELOG.md` puestos al día.
- Las reglas del proyecto pasan a `AGENTS.md`.

### 4. Cómo se validó

- **Tests mutados.** Se aplicaron 54 cambios deliberados, de uno en uno, al registro, al
  estado, a la API y a la guarda (permitir apagar un módulo base, cortar solo las peticiones
  `GET`, no mirar si un módulo está ocupado...). Los que la suite no detectaba se
  convirtieron en tests: de ahí salen la mitad de los 42.
- **Interfaz mirada.** El panel se revisó renderizado, en castellano y en inglés, a tres
  tamaños de ventana y solo con teclado. De esa revisión salen el foco que se conserva al
  accionar un interruptor, los mensajes de módulo ocupado y de backend caído en el idioma
  de la interfaz, y el descarte de un listado pedido antes de un cambio.
- **Corte de `core/benchmark.py`.** Los 23 nombres movidos se compararon por AST y por
  texto con la versión anterior, y se puntuaron 600 respuestas con los cuatro scorers en
  ambas versiones: mismas notas. De paso se añadieron 12 tests sobre comportamiento de los
  scorers que no estaba cubierto.
- **Sin cubrir:** el binario empaquetado no se construyó (se comprobó que el grafo de
  PyInstaller incluye los paquetes nuevos), y el servidor MCP se probó por HTTP y con un
  transporte simulado, no con un cliente MCP real.

## Lo que queda abierto

### Posibles fallos de comportamiento

Salieron de leer el código durante la auditoría. **Ninguno está reproducido**: hay que
confirmarlos con una ejecución antes de tocarlos.

| # | Dónde | Qué pasaría |
|---|---|---|
| 1 | `BenchmarkRunner.run`, envío del evento final | Si nadie consume el stream y la cola de eventos se llena, la ejecución no termina y el motor queda bloqueado para las siguientes |
| 2 | Reutilización del motor ya arrancado | Solo compara modelo, cuantización y proyector. Una ejecución con otro contexto u otra KV mediría con la configuración anterior |
| 3 | GGUF locales | Dos ficheros distintos de la misma arquitectura comparten id (`<arquitectura>-local`); con la misma cuantización el segundo podría medir el primero |
| 4 | Scorer de código en la app instalada | Lanza `sys.executable`, que en el binario empaquetado no es un intérprete de Python |
| 5 | Sandbox de código | Varias vías para saltarse los bloqueos; es defensa en profundidad frente a código alucinado, no frente a un atacante |
| 6 | Parada del motor nativo dentro del benchmark | Llamada síncrona de varios segundos en el bucle de eventos |
| 7 | Estado final de una ejecución | Se guarda como `done` aunque haya terminado con error o cancelada |

### Siguientes cortes de `core/benchmark.py`

Por orden de riesgo, de menor a mayor:

1. Clientes de streaming y juez LLM → `core/bench/clients.py`, `core/bench/judge.py`. Antes,
   un test con `httpx.MockTransport`: hoy no tienen ninguno.
2. Espera y diagnóstico del motor → `core/bench/engine_wait.py`.
3. Sandbox de código → `core/bench/code_exec.py`, sin tocar el preámbulo y con un test que
   ejecute cada bloqueo.
4. Contratos de la API (`BenchmarkRequest`, validadores) → `core/bench/contracts.py`.
5. Arranque de motores. Es el de más riesgo: no tiene tests y cambia el estado del runner.

No se recomienda partir `_run_one`, `_one_pass` ni `run`: concentran el rigor estadístico.

### Otros

- `core/serve.py` duplica la espera de arranque y la construcción de flags de `llama-server`
  en vez de compartirlas con el benchmark. Su espera no detecta un motor que muere.
- `PROJECT_BRIEF.md` sigue describiendo la API de la primera versión.
- `BenchmarkView.jsx` y `ServeView.jsx` siguen siendo ficheros grandes.

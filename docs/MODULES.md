# Módulos

InferBench está hecho de módulos. Cada uno es una función completa de la app (benchmark,
historial, servir un modelo, MCP…) con sus rutas, sus dependencias y su interruptor en
**Ajustes → Funciones**.

Apagar un módulo no es esconder una página: **el backend deja de atender sus rutas** y
responde `503`. Los datos no se tocan; al encenderlo otra vez todo sigue donde estaba.

## Qué módulos hay

| Id | Qué hace | Rutas | Necesita | Se puede apagar |
|---|---|---|---|---|
| `system` | Salud, hardware y los propios módulos | `/api/health`, `/api/hardware`, `/api/modules`, `/api/system` | — | No (base) |
| `catalog` | Catálogo, GGUF locales, compatibilidad, recomendaciones | `/api/models`, `/api/optimize` | — | No (base) |
| `engines` | Instalar, arrancar y parar motores | `/api/engines` | — | No (base) |
| `benchmark` | Baterías de benchmark y barridos de cuantización | `/api/benchmark` | — | Sí |
| `history` | Consultar, comparar y exportar ejecuciones | `/api/history` | — | Sí |
| `quality` | Medir el daño de cada cuantización | `/api/quality` | — | Sí |
| `serve` | Mantener un modelo cargado (chat e imagen) | `/api/serve` | — | Sí |
| `mcp` | Servidor MCP para Claude Desktop, Cursor… | `/mcp` | `serve` | Sí |
| `cloud_keys` | Claves de proveedores cloud en el keyring | `/api/keys` | — | Sí |
| `lookspan` | Exportar cada ejecución como traza | (ninguna) | `benchmark` | Sí |

Los tres módulos **base** son los que usan todos los demás. Aparecen en Ajustes → Funciones, bloqueados,
para que se vea de qué depende el resto.

## Cómo se comporta

- **Todo encendido por defecto.** Solo se guarda lo que cambias. Una instalación que se
  actualiza y estrena un módulo lo recibe encendido.
- **Las dependencias se arrastran.** Apagar `serve` apaga también `mcp`. Encender `mcp`
  enciende `serve`. Encender `serve` no enciende `mcp`: eso lo decides tú.
- **Un módulo en uso no se apaga.** Con un benchmark o un barrido en curso, una medida de
  calidad a medias o un modelo servido, el cambio se rechaza (`409`) y dice por qué. Cortar
  las rutas con un modelo cargado dejaría la VRAM ocupada sin un botón para soltarla.
- **MCP se corta entero.** Las tools de MCP son peticiones normales a rutas de otros
  módulos, y por stdio ni siquiera pasan por `/mcp`. El servidor MCP marca sus llamadas con
  la cabecera `x-inferbench-client: mcp`, y con el módulo apagado esas llamadas reciben
  `503` aunque la ruta sea de un módulo encendido.
- **El estado se guarda en el SQLite** de la app (tabla `module_state`), junto al historial.

## API

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/api/modules` | Lista de módulos con `enabled`, `core`, `requires`, `required_by`, `prefixes` y `busy` |
| PUT | `/api/modules/{id}` | Cuerpo `{"enabled": true\|false}`. Devuelve `changed` (ids que han cambiado, incluidos los arrastrados) y la lista completa |

Respuestas de `PUT`: `400` si el módulo es base, `404` si no existe, `409` si está en uso.

Una ruta de un módulo apagado responde:

```json
{
  "detail": "Module 'history' is disabled. Enable it in Settings > Features.",
  "code": "module_disabled",
  "module": "history"
}
```

## Cómo está hecho

```
backend/modules/registry.py   la tabla: id, routers, prefijos, dependencias, «¿en uso?»
backend/modules/state.py      qué está encendido (tabla module_state) y las reglas de arrastre
backend/api/modules.py        /api/modules
backend/main.py               monta los routers desde el registro + la guarda por petición
frontend/src/lib/modules.js     qué ruta depende de qué módulo (lógica pura, con tests)
frontend/src/state/modules.jsx  estado compartido en la interfaz (contexto de React)
frontend/src/pages/settings/    Ajustes → Funciones
```

Tres decisiones que no son obvias:

1. **El registro es una tabla estática con imports normales.** Sin `importlib` ni recorrer
   carpetas: PyInstaller solo sigue imports estáticos, y un registro dinámico funcionaría en
   desarrollo y dejaría la app instalada sin rutas.
2. **Las rutas están siempre montadas; lo que cambia es si se atienden.** La guarda de
   `main.py` lo decide en cada petición. Montar y desmontar routers en caliente no es fiable
   en Starlette y dejaría a `/mcp` sin su gestor de sesiones.
3. **La guarda decide por prefijo de ruta**, no por router: `/mcp` es una sub-app montada y
   no tiene router. Por eso cada módulo declara sus `prefixes`, y un test comprueba que toda
   ruta montada pertenece a algún módulo.

## Añadir un módulo

1. Escribe su router en `backend/api/<nombre>.py`, como los demás.
2. Añade una entrada a `MODULES` en `backend/modules/registry.py` con su `id`, sus `routers`,
   sus `prefixes` y, si los tiene, `requires` y `busy`.
   - `busy` devuelve un texto en inglés si apagarlo ahora dejaría trabajo a medias.
   - Si no tiene rutas (como `lookspan`), consulta `module_state.is_enabled("<id>")` en el
     punto donde hace su trabajo.
3. En el frontend, añade su nombre y descripción a `domain.module` en
   `frontend/src/i18n/strings/domain.js` (español e inglés). Si tiene página propia, añade la
   ruta en `App.jsx`, el enlace en `layout/Sidebar.jsx` y la dependencia en `ROUTE_MODULE`
   (`frontend/src/lib/modules.js`).
4. Pasa los tests. `backend/tests/test_modules.py` falla si el router no tiene dueño, si una
   ruta queda sin módulo o si una dependencia no existe; `frontend/src/lib/modules.test.js`
   falla si falta la traducción.

## Venir de la versión anterior

Antes había dos «modos» (Benchmark y Serve / MCP) en Ajustes, guardados en el navegador
(`localStorage`, clave `inferbench:modes`), que solo escondían pestañas. La primera vez que
la app nueva habla con el backend, traduce ese valor a módulos apagados y borra la clave:

- Modo Benchmark apagado → `benchmark`, `quality` e `history` apagados. Dashboard, Modelos y
  Motores pasan a ser base y se ven siempre.
- Modo Serve apagado → `serve` apagado (y `mcp` con él).

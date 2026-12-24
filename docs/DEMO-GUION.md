# Guion de la demo (`assets/inferbench-demo.gif`)

`scripts/record-demo.mjs` graba lo que dice este documento. Si cambias uno, cambia el otro. El mapa
de páginas está en [FRONTEND.md](FRONTEND.md).

**Regla que manda: nada simulado ni acelerado.** El equipo es el de verdad, la comparación se mide en
la gráfica mientras se graba y la respuesta de la conversación la escribe el modelo en ese momento.
Lo que no se puede enseñar de verdad se quita del guion. Se cortan las esperas; lo que queda va a
velocidad real.

## Historia

Una persona quiere un modelo de IA en su ordenador. Ve qué puede mover su equipo, elige un modelo,
mide dos versiones, se queda con la que compensa y la usa. Cinco escenas, un solo modelo, cada una
sale de un botón de la anterior.

| # | Escena | Página | Qué se tiene que entender |
|---|---|---|---|
| 1 | Qué puede hacer tu equipo | Inicio | La app conoce tu gráfica y recomienda modelos que van fluidos |
| 2 | Este modelo, ¿me sirve? | Modelos → ficha | Un veredicto en palabras y la configuración para este equipo |
| 3 | Medirlo | Medir → En curso | Se mide de verdad: velocidad, espera y acierto, versión a versión |
| 4 | Cuál compensa | Resultados → Comparar | Qué gana cada una, y dónde la diferencia no es clara |
| 5 | Usarlo | Usar → Conectar otras apps | Conversar en local y dar la dirección a otros programas |

## Escenas

**1 · Inicio.** Quieto en «What your computer can do» y desplazamiento hasta «Recommended for your
computer». Sale: clic en Models.

**2 · Ficha de un modelo.** Se escribe `llama 3.2 1b` en el buscador y se abre el único resultado. En
la ficha, primero el veredicto y la barra de memoria, después «Recommended setup». Sale: «Measure
performance».

**3 · Medir.** «Compare several» con `Q6_K` y `Q4_K_M`, las siete preguntas recomendadas y «Start the
comparison». De la medición entran tres tramos: la carga del modelo, la primera versión y la segunda,
con la primera ya terminada. Al acabar, la frase que dice cuál elegir y la tabla. Sale: «See full
comparison».

**4 · Comparar.** «Which wins at what» y las barras pregunta a pregunta. Sale: el nombre de la
versión que ha recomendado la app, y en su página «Use this model».

**5 · Usar.** «Load and start», una de las preguntas sugeridas y la respuesta con sus tok/s. Después
«Connect other apps»: la dirección compatible con OpenAI y el comienzo de los pasos para MCP.

## Antes de grabar

1. **La gráfica, sin ningún otro motor.** El grabador lo comprueba al empezar con llama.cpp, Ollama y
   el motor de imagen, y si entra otro durante la medición anula la toma. Los de Docker (vLLM, SGLang y
   TGI) hay que mirarlos a mano con `docker ps`.
2. **El equipo, tranquilo.** Con la CPU al 100 % por otro programa, la misma versión de este modelo
   bajó de 139 a 77 tok/s entre dos tomas. El grabador avisa si la CPU pasa del 40 %.
3. **Modelos ya descargados:** `Llama-3.2-1B-Instruct` en `Q6_K` y `Q4_K_M`. Si falta uno, el grabador
   se para antes de medir: la escena sería una descarga.
4. **Base de datos nueva**, para no enseñar ni tocar el historial de nadie. Con ella, Inicio sale
   sin pruebas anteriores. El primer paso, «Choose a model», aparece hecho porque los modelos ya están
   en el disco.

`INFERBENCH_DB_PATH` solo aísla la base de datos. Las descargas, las claves y las medidas de pérdida
por compresión van a la carpeta real de InferBench: no se graban aquí.

## Grabar

El 7777 puede tenerlo la app instalada, así que todo va por otros puertos. Cada bloque, en su propia
ventana de PowerShell y desde la raíz del repo:

```powershell
cd backend; $env:INFERBENCH_DB_PATH = "$env:TEMP\demo-$(Get-Date -Format yyyyMMdd-HHmmss).sqlite"; .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 7790
```

```powershell
cd frontend; $env:INFERBENCH_PORT = "7790"; $env:VITE_PORT = "5180"; npx vite --mode proxy
```

El grabador se lanza desde una carpeta que tenga Playwright instalado (`npm i playwright`; no hace
falta descargar sus navegadores, usa Chrome). La toma queda en
`C:\tmp\ib-rec\toma.mp4`, y al terminar o al fallar se paran la medición y el motor.

```powershell
cd C:\tmp\pw-runner; node C:\ruta\a\inferbench\scripts\record-demo.mjs
```

Para ensayar el recorrido hasta antes de medir, sin usar la gráfica. Deja su vídeo en
`C:\tmp\ib-rec\ensayo`:

```powershell
$env:IB_DRY = "1"; node C:\ruta\a\inferbench\scripts\record-demo.mjs; Remove-Item Env:IB_DRY
```

Y el GIF, desde Git Bash en la raíz del repo:

```bash
scripts/build-demo-gif.sh C:/tmp/ib-rec/toma.mp4 assets/inferbench-demo.gif
```

## Parámetros

| Parámetro | Valor | Por qué |
|---|---|---|
| Ventana | 1120×700 | La navegación lateral aparece a partir de 1024. Más ancha, el texto no se lee en el GIF. |
| GIF | 800×500 | Es el ancho al que lo pintan el README y la web. |
| Fotogramas | 10 por segundo | Suficiente para texto y desplazamientos. |
| Colores | 128, sin tramado | La interfaz son colores planos. El tramado solo añadía ruido y peso. |
| Tema | claro | El mismo que las capturas del README. `IB_THEME=dark` graba el oscuro. |
| Idioma | inglés | El GIF también se enlaza desde textos en inglés. `IB_LANG=es` graba en español. |

El grabador busca cada botón por su rol y por el texto de `frontend/src/i18n/strings`, así que un
cambio de texto o de estilo no lo rompe. Un cambio de recorrido, sí.

En el navegador, la configuración de MCP lleva una ruta de ejemplo, porque la de verdad solo la sabe
la app instalada. Por eso la última escena no llega a enseñarla.

## Toma publicada

24 de diciembre de 2026, RTX 3070. 56 s y 2,2 MB.

| Tramo | Segundos |
|---|---|
| 1 · Inicio | 0,0 – 4,7 |
| 2 · Buscar el modelo y ficha | 4,7 – 15,6 |
| 3 · Elegir, medir y conclusión | 15,6 – 32,3 |
| 4 · Comparar | 32,3 – 40,1 |
| 5 · Cargar, conversar y conectar | 40,1 – 55,8 |

Medido durante la grabación:

| Versión | Velocidad | Acierto | Espera inicial |
|---|---|---|---|
| `Q6_K` (la recomendada) | 248 tok/s | 78/100 | 70 ms |
| `Q4_K_M` | 320 tok/s | 72/100 | 62 ms |

Medir y Comparar dicen lo mismo: `Q4_K_M` es más rápida y `Q6_K` acierta más. La gráfica estaba libre.
La CPU iba al 34 % de media en el minuto anterior y al 44 % en la comprobación del grabador, algo por
encima de su aviso; aun así las velocidades salieron estables (±7 tok/s).

La toma es anterior al examen de preguntas muy difíciles. Hoy el paso de las preguntas tiene un botón más
y «Todas» cuenta más preguntas, y la ficha de la prueba añade «Acierto por tema». Las cifras y las
conclusiones no cambian.

## Comprobar el resultado

Mirar fotogramas de las cinco escenas, no solo que el fichero exista:

- [ ] Dura menos de 60 s y pesa menos de 5 MB.
- [ ] Ninguna pantalla a medio cargar que dé tiempo a leer, ningún aviso ni error, ningún texto en otro idioma.
- [ ] Las cifras de la conclusión, de la comparación y de la ficha de la prueba son las mismas.
- [ ] La versión que se usa al final es la que ha recomendado la app.
- [ ] El texto se lee a 800 px de ancho.

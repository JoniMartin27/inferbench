// Glosario. <Term k="quant"> enseña `short` donde aparece la palabra; la página Ayuda enseña
// `short` + `more`. Cada entrada: name (cómo se escribe), short (una o dos frases), more.
export const es = {
  model: {
    name: "Modelo",
    short: "El «cerebro» que genera las respuestas. Es un fichero que se descarga y funciona sin internet.",
    more: "Los hay de muchos tamaños. Uno mayor suele responder mejor, pero necesita más memoria y va más despacio.",
  },
  engine: {
    name: "Motor",
    short: "El programa que hace funcionar el modelo. InferBench lo instala y lo configura por ti.",
    more: "El mismo modelo puede ir más rápido o más lento según el motor. Si no sabes cuál elegir, llama.cpp es la opción segura.",
  },
  params: {
    name: "Parámetros",
    short: "El tamaño del modelo. 7B son siete mil millones de parámetros.",
    more: "Más parámetros suelen dar mejores respuestas y ocupan más memoria.",
  },
  quant: {
    name: "Versión comprimida (cuantización)",
    short: "El mismo modelo guardado con menos precisión para que ocupe menos y vaya más rápido. Q4 comprime más que Q8.",
    more: "Q4_K_M es el equilibrio habitual: ocupa cerca de la cuarta parte que el original. Por debajo de Q4 la pérdida de calidad empieza a notarse.",
  },
  vram: {
    name: "Memoria de la gráfica (VRAM)",
    short: "La memoria propia de la tarjeta gráfica. Si el modelo cabe entero en ella, va a la máxima velocidad.",
    more: "InferBench deja siempre una parte libre para que la pantalla siga funcionando con normalidad.",
  },
  token: {
    name: "Token",
    short: "Un trozo de palabra. Mil tokens son unas 750 palabras.",
    more: "La velocidad y la memoria de los modelos se miden en tokens.",
  },
  speed: {
    name: "Velocidad (tok/s)",
    short: "Cuántos tokens escribe por segundo. A partir de unos 10 ya escribe más deprisa de lo que se lee.",
    more: "InferBench repite cada pregunta varias veces y se queda con el valor central. El margen (±) indica cuánto varía.",
  },
  ttft: {
    name: "Espera inicial (TTFT)",
    short: "El tiempo desde que preguntas hasta que aparece la primera palabra.",
    more: "Crece con la longitud de lo que envías, porque el modelo tiene que leerlo antes de responder.",
  },
  prefill: {
    name: "Velocidad de lectura (prefill)",
    short: "Cuántos tokens por segundo lee de tu mensaje antes de empezar a responder.",
    more: "Importa sobre todo si trabajas con documentos largos.",
  },
  score: {
    name: "Acierto",
    short: "Nota de 0 a 100 que resume cuántas comprobaciones supera la respuesta. Se calcula en tu equipo, sin enviar nada fuera.",
    more: "Cada pregunta tiene comprobaciones fijas: datos que deben aparecer, un formato exacto o un código que tiene que funcionar. Solo son comparables las notas de la misma pregunta.",
  },
  context: {
    name: "Memoria de conversación (contexto)",
    short: "Cuánto texto puede tener en cuenta a la vez, sumando lo que envías y lo que responde.",
    more: "Más contexto ocupa más memoria de la gráfica. En automático, InferBench elige el mayor que no frena al modelo.",
  },
  kv: {
    name: "Compresión de la memoria de conversación (KV cache)",
    short: "Guarda la conversación ocupando menos memoria, a cambio de una pequeña pérdida de precisión.",
    more: "Libera sitio para un modelo mayor o para conversaciones más largas. Con «Ligera» la pérdida es mínima.",
  },
  moe: {
    name: "Mezcla de expertos (MoE)",
    short: "Un modelo grande dividido en partes, de las que solo trabajan unas pocas en cada palabra.",
    more: "Por eso puede ir a buen ritmo aunque no quepa entero en la gráfica: lo que no se usa espera en la RAM.",
  },
  gguf: {
    name: "GGUF",
    short: "El formato de fichero de los modelos que usa llama.cpp. LM Studio y otras apps usan el mismo.",
    more: "Si ya tienes ficheros .gguf en el disco, InferBench los encuentra y no los vuelve a descargar.",
  },
  sweep: {
    name: "Comparar versiones",
    short: "Mide varias versiones comprimidas del mismo modelo, una detrás de otra, para ver cuál compensa.",
    more: "Al terminar puedes ponerlas una junto a otra en Resultados.",
  },
  compressionLoss: {
    name: "Pérdida por compresión",
    short: "Cuánto cambian las respuestas de una versión comprimida frente a la mejor versión que tienes.",
    more: "Es más sensible que la nota de acierto: detecta cambios antes de que el modelo empiece a fallar preguntas.",
  },
  sameTop: {
    name: "Coincidencia con la referencia",
    short: "De cada cien palabras, en cuántas elegiría la misma que la versión de referencia.",
    more: "Por encima de 95 no se nota. Por debajo de 80 ya es otro modelo.",
  },
  perplexity: {
    name: "Perplejidad",
    short: "Mide cuánto le sorprende al modelo un texto normal. Cuanto más baja, mejor.",
    more: "Sirve para comparar versiones del mismo modelo, no modelos distintos.",
  },
  kld: {
    name: "Divergencia KL",
    short: "Mide cuánto se alejan las probabilidades de la versión comprimida de las de la referencia. Cero es idéntica.",
    more: "Es la medida habitual entre quienes publican versiones comprimidas.",
  },
  speculative: {
    name: "Decodificación especulativa",
    short: "Un modelo pequeño adelanta las palabras y el grande solo las comprueba, para ir más rápido.",
    more: "Necesita un segundo modelo compatible y solo funciona con vLLM y SGLang.",
  },
  temperature: {
    name: "Creatividad (temperatura)",
    short: "Con valores bajos responde de forma más previsible; con valores altos, más variada.",
    more: "0,7 es un punto medio. Para datos o código conviene bajarla.",
  },
  systemPrompt: {
    name: "Instrucciones para el modelo",
    short: "Un texto que el modelo tiene en cuenta en toda la conversación: su papel, el tono o el idioma.",
    more: "Por ejemplo: «Responde siempre en español y en menos de tres frases».",
  },
  steps: {
    name: "Pasos",
    short: "Cuántas veces refina la imagen. Más pasos dan más detalle y tardan más.",
    more: "Los modelos rápidos, como SD-Turbo, están pensados para muy pocos pasos.",
  },
  cfg: {
    name: "Fidelidad al texto (CFG)",
    short: "Cuánto se ciñe la imagen a lo que has escrito. Demasiado alto la deforma.",
    more: "Cada modelo trae un valor recomendado; conviene moverse cerca de él.",
  },
  seed: {
    name: "Semilla",
    short: "El número de partida de la imagen. La misma semilla con el mismo texto da la misma imagen.",
    more: "Guárdala si quieres repetir un resultado o cambiar solo un detalle.",
  },
  mcp: {
    name: "MCP",
    short: "Un estándar para que apps como Claude Desktop o Cursor usen herramientas externas; en este caso, tus modelos.",
    more: "Se copia una configuración en la otra app y ya puede cargar modelos, conversar y crear imágenes.",
  },
  endpoint: {
    name: "Dirección de conexión",
    short: "La dirección local a la que otros programas envían sus preguntas. Usa el mismo formato que OpenAI.",
    more: "Solo responde a programas de este equipo.",
  },
};

export const en = {
  model: {
    name: "Model",
    short: "The “brain” that generates the answers. It's a file you download, and it works offline.",
    more: "They come in many sizes. A bigger one usually answers better, but needs more memory and runs slower.",
  },
  engine: {
    name: "Engine",
    short: "The program that runs the model. InferBench installs and configures it for you.",
    more: "The same model can be faster or slower depending on the engine. If you're not sure, llama.cpp is the safe choice.",
  },
  params: {
    name: "Parameters",
    short: "The size of the model. 7B means seven billion parameters.",
    more: "More parameters usually mean better answers and more memory.",
  },
  quant: {
    name: "Compressed version (quantization)",
    short: "The same model stored with less precision so it takes less space and runs faster. Q4 is more compressed than Q8.",
    more: "Q4_K_M is the usual balance: about a quarter of the original size. Below Q4, the quality loss starts to show.",
  },
  vram: {
    name: "Graphics memory (VRAM)",
    short: "The graphics card's own memory. If the model fits entirely in it, it runs at full speed.",
    more: "InferBench always leaves some free so your screen keeps working normally.",
  },
  token: {
    name: "Token",
    short: "A piece of a word. A thousand tokens is about 750 words.",
    more: "Model speed and memory are measured in tokens.",
  },
  speed: {
    name: "Speed (tok/s)",
    short: "How many tokens it writes per second. Above about 10 it already writes faster than you read.",
    more: "InferBench repeats each question several times and keeps the middle value. The margin (±) shows how much it varies.",
  },
  ttft: {
    name: "Initial wait (TTFT)",
    short: "The time from asking until the first word appears.",
    more: "It grows with the length of what you send, because the model has to read it before answering.",
  },
  prefill: {
    name: "Reading speed (prefill)",
    short: "How many tokens per second it reads from your message before it starts answering.",
    more: "It matters most when you work with long documents.",
  },
  score: {
    name: "Accuracy",
    short: "A score from 0 to 100 for how many checks the answer passes. It's worked out on your computer; nothing is sent out.",
    more: "Each question has fixed checks: facts that must appear, an exact format, or code that has to work. Only scores for the same question are comparable.",
  },
  context: {
    name: "Conversation memory (context)",
    short: "How much text it can take into account at once, counting what you send and what it answers.",
    more: "More context takes more graphics memory. On automatic, InferBench picks the largest that doesn't slow the model down.",
  },
  kv: {
    name: "Conversation memory compression (KV cache)",
    short: "Stores the conversation in less memory, at the cost of a little precision.",
    more: "Frees room for a bigger model or longer conversations. With “Light”, the loss is minimal.",
  },
  moe: {
    name: "Mixture of experts (MoE)",
    short: "A large model split into parts, of which only a few work on each word.",
    more: "That's why it can keep a good pace even if it doesn't fully fit in the graphics card: the unused parts wait in RAM.",
  },
  gguf: {
    name: "GGUF",
    short: "The file format of the models llama.cpp uses. LM Studio and other apps use the same one.",
    more: "If you already have .gguf files on disk, InferBench finds them and won't download them again.",
  },
  sweep: {
    name: "Compare versions",
    short: "Measures several compressed versions of the same model, one after another, to see which one is worth it.",
    more: "When it finishes you can put them side by side in Results.",
  },
  compressionLoss: {
    name: "Compression loss",
    short: "How much a compressed version's answers change compared with the best version you have.",
    more: "It's more sensitive than the accuracy score: it spots changes before the model starts failing questions.",
  },
  sameTop: {
    name: "Match with the reference",
    short: "Out of a hundred words, how many times it would pick the same one as the reference version.",
    more: "Above 95 you won't notice. Below 80 it's practically another model.",
  },
  perplexity: {
    name: "Perplexity",
    short: "How surprised the model is by ordinary text. Lower is better.",
    more: "Useful for comparing versions of the same model, not different models.",
  },
  kld: {
    name: "KL divergence",
    short: "How far the compressed version's probabilities drift from the reference. Zero is identical.",
    more: "It's the usual measure among people who publish compressed versions.",
  },
  speculative: {
    name: "Speculative decoding",
    short: "A small model guesses the next words and the big one only checks them, to go faster.",
    more: "It needs a second, compatible model and only works with vLLM and SGLang.",
  },
  temperature: {
    name: "Creativity (temperature)",
    short: "Low values give more predictable answers; high values, more varied ones.",
    more: "0.7 is a middle ground. Lower it for facts or code.",
  },
  systemPrompt: {
    name: "Instructions for the model",
    short: "Text the model keeps in mind for the whole conversation: its role, tone or language.",
    more: "For example: “Always answer in English, in under three sentences”.",
  },
  steps: {
    name: "Steps",
    short: "How many times it refines the image. More steps give more detail and take longer.",
    more: "Fast models such as SD-Turbo are designed for very few steps.",
  },
  cfg: {
    name: "Faithfulness to the text (CFG)",
    short: "How closely the image follows what you wrote. Too high distorts it.",
    more: "Each model comes with a recommended value; stay close to it.",
  },
  seed: {
    name: "Seed",
    short: "The image's starting number. The same seed with the same text gives the same image.",
    more: "Keep it if you want to repeat a result or change just one detail.",
  },
  mcp: {
    name: "MCP",
    short: "A standard that lets apps such as Claude Desktop or Cursor use external tools; here, your models.",
    more: "Copy a configuration into the other app and it can load models, chat and create images.",
  },
  endpoint: {
    name: "Connection address",
    short: "The local address other programs send their questions to. It uses the same format as OpenAI.",
    more: "It only answers programs on this computer.",
  },
};

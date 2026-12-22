export const es = {
  title: "Ayuda",
  lead: "Primeros pasos, dudas frecuentes y qué significa cada palabra.",
  steps: {
    title: "Primeros pasos",
    home: { title: "Mira qué puede tu equipo", body: "Inicio te dice qué tamaño de modelo va fluido y te recomienda algunos.", link: "Ir a Inicio" },
    models: { title: "Elige un modelo", body: "Fíjate en la etiqueta «Va fluido». Si dudas, empieza por uno pequeño.", link: "Ir a Modelos" },
    measure: { title: "Mídelo", body: "InferBench descarga lo que falte, lo arranca y comprueba velocidad y acierto. La primera vez tarda más por la descarga.", link: "Ir a Medir" },
    use: { title: "Úsalo", body: "Conversa con él, crea imágenes o conéctalo a otra app de tu equipo.", link: "Ir a Usar" },
    results: { title: "Compara", body: "Mide otro modelo u otra versión y ponlos uno al lado del otro.", link: "Ir a Resultados" },
  },
  faq: {
    title: "Preguntas frecuentes",
    privacy: {
      q: "¿Sale algo de mi equipo?",
      a: "Los modelos se ejecutan en tu equipo y tus conversaciones y resultados se guardan en él. InferBench usa internet para descargar modelos y motores (Hugging Face, GitHub y, si los usas, Ollama o Docker). Solo se envían preguntas fuera si tú mides un modelo en la nube con tu clave, o si configuras el envío a un servidor Lookspan.",
    },
    slow: {
      q: "¿Por qué va lento?",
      a: "Lo más habitual es que el modelo no quepa entero en la memoria de la gráfica y parte se calcule en el procesador. Elige uno más pequeño o una versión más comprimida, y cierra otros programas que usen la gráfica (juegos, edición de vídeo, navegador con muchas pestañas).",
    },
    space: {
      q: "¿Cuánto ocupa y dónde se guarda?",
      a: "Un modelo pequeño ocupa menos de 1 GB y uno de 7B comprimido, unos 4 o 5 GB. En Windows se guardan en %APPDATA%\\InferBench\\models; en macOS y Linux, en ~/.inferbench/models. La app todavía no los borra: puedes hacerlo tú desde esa carpeta.",
      link: "Ver carpetas de modelos",
    },
    version: {
      q: "¿Qué versión de un modelo elijo?",
      a: "Si no lo tienes claro, Q4_K_M: ocupa cerca de la cuarta parte que el original y apenas se nota. Si te sobra memoria, Q5 o Q6 afinan un poco más. Por debajo de Q4 la calidad empieza a caer.",
    },
    docker: {
      q: "¿Necesito Docker?",
      a: "No. llama.cpp, Ollama, la creación de imágenes y los modelos en la nube funcionan sin él. Solo hace falta, junto con una gráfica NVIDIA, para vLLM, SGLang y TGI, que están pensados para servidores.",
      link: "Ver motores",
    },
    code: {
      q: "¿Se ejecuta código en mi equipo?",
      a: "Sí, en las preguntas de programación: para saber si el código que escribe el modelo funciona, se ejecuta en un proceso aparte y restringido (sin red, sin crear procesos y sin escribir fuera de una carpeta temporal). Ninguna restricción así es infalible. Si prefieres evitarlo, no marques esas preguntas al medir, o define INFERBENCH_CODE_EXEC=0.",
      link: "Ver variables de entorno",
    },
    score: {
      q: "¿Qué significa la nota de acierto?",
      a: "Es un número de 0 a 100: cuántas comprobaciones fijas supera la respuesta (datos que deben aparecer, un formato exacto o código que funcione). Sirve para comparar modelos en las mismas preguntas; no mide lo agradable o creativa que es la respuesta.",
    },
  },
  glossary: {
    title: "Qué significa cada palabra",
    search: "Buscar una palabra",
    empty: "No hay ninguna palabra así",
    emptyHint: "Prueba con otra o borra la búsqueda.",
    group: {
      basics: "Lo básico",
      memory: "Tamaño y memoria",
      measures: "Lo que se mide",
      use: "Al usar un modelo",
    },
  },
};

export const en = {
  title: "Help",
  lead: "First steps, common questions and what each word means.",
  steps: {
    title: "First steps",
    home: { title: "See what your computer can do", body: "Home tells you which model size runs smoothly and recommends a few.", link: "Go to Home" },
    models: { title: "Choose a model", body: "Look for the “Runs smoothly” label. If in doubt, start with a small one.", link: "Go to Models" },
    measure: { title: "Measure it", body: "InferBench downloads what's missing, starts it and checks speed and accuracy. The first time takes longer because of the download.", link: "Go to Measure" },
    use: { title: "Use it", body: "Chat with it, create images or connect it to another app on your computer.", link: "Go to Use" },
    results: { title: "Compare", body: "Measure another model or version and put them side by side.", link: "Go to Results" },
  },
  faq: {
    title: "Common questions",
    privacy: {
      q: "Does anything leave my computer?",
      a: "Models run on your computer, and your conversations and results are stored on it. InferBench uses the internet to download models and engines (Hugging Face, GitHub and, if you use them, Ollama or Docker). Questions are only sent out if you measure a cloud model with your key, or if you set up sending to a Lookspan server.",
    },
    slow: {
      q: "Why is it slow?",
      a: "Most often the model doesn't fit entirely in graphics memory, so the processor does part of the work. Pick a smaller one or a more compressed version, and close other programs that use the graphics card (games, video editing, a browser with many tabs).",
    },
    space: {
      q: "How much space does it take, and where is it stored?",
      a: "A small model takes under 1 GB and a compressed 7B one about 4 or 5 GB. On Windows they're stored in %APPDATA%\\InferBench\\models; on macOS and Linux, in ~/.inferbench/models. The app can't delete them yet: you can do it yourself from that folder.",
      link: "View model folders",
    },
    version: {
      q: "Which version of a model should I pick?",
      a: "If you're not sure, Q4_K_M: about a quarter of the original size and you'll barely notice. If you have memory to spare, Q5 or Q6 are a little finer. Below Q4, quality starts to drop.",
    },
    docker: {
      q: "Do I need Docker?",
      a: "No. llama.cpp, Ollama, image creation and cloud models work without it. It's only needed, together with an NVIDIA card, for vLLM, SGLang and TGI, which are built for servers.",
      link: "View engines",
    },
    code: {
      q: "Is code run on my computer?",
      a: "Yes, in the programming questions: to know whether the code the model writes works, it's run in a separate, restricted process (no network, no new processes, no writing outside a temporary folder). No restriction like this is bulletproof. If you'd rather avoid it, don't tick those questions when measuring, or set INFERBENCH_CODE_EXEC=0.",
      link: "View environment variables",
    },
    score: {
      q: "What does the accuracy score mean?",
      a: "A number from 0 to 100: how many fixed checks the answer passes (facts that must appear, an exact format, or code that works). It's for comparing models on the same questions; it doesn't measure how pleasant or creative the answer is.",
    },
  },
  glossary: {
    title: "What each word means",
    search: "Search for a word",
    empty: "No such word",
    emptyHint: "Try another one or clear the search.",
    group: {
      basics: "The basics",
      memory: "Size and memory",
      measures: "What is measured",
      use: "When using a model",
    },
  },
};

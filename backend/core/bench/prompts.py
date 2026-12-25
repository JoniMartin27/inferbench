"""Modelos de prompt y su carga desde `data/prompts.json` (movido tal cual de core/benchmark.py)."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import BaseModel

PROMPTS_FILE = Path(__file__).resolve().parent.parent.parent / "data" / "prompts.json"


class Check(BaseModel):
    """Una comprobación verificable sobre la respuesta del modelo.

    El checklist de `keywords` solo sabe preguntar «¿aparece esta palabra?», y eso deja pasar
    respuestas incorrectas (MEDIDO sobre el historial real: 5 de 38 notas perfectas del prompt
    de planetas tenían los planetas DESORDENADOS aunque el enunciado pedía orden, y "250"
    casaba dentro de "2500"). `Check` añade las preguntas que sí distinguen:

    - `any`     : aparece alguno de los sinónimos de `of` (equivalente a un grupo de keywords).
    - `number`  : `value` aparece como número COMPLETO (no como prefijo de otro) y, si se da
                  `near`, cerca de un ancla — así se comprueba la ASIGNACIÓN (Ana→500), no
                  solo que el número esté suelto por ahí.
    - `order`   : los grupos de `of` aparecen y además EN ESE ORDEN.
    - `regex`   : la respuesta casa un patrón (cumplimiento de formato exacto).
    - `absent`  : NINGUNO de los términos de `of` aparece — trampas: cifras señuelo, datos
                  que no están en la fuente, respuestas al distractor. Castiga alucinar.
    - `answer`  : la respuesta FINAL bajo una clave («Q1: 42»), que se compara entera. Manda la
                  última línea con esa clave: el modelo puede pensar en voz alta antes, pero
                  no cobrar por enumerar candidatos («Q1: 41 o 42» falla).
    - `json`    : la respuesta es JSON y el valor en `path` es `equals`. Compara estructura y
                  tipo, no cómo está escrito.
    - `count`   : el patrón aparece entre `min` y `max` veces (palabras, líneas, repeticiones).
    """

    kind: str  # any | number | order | regex | absent | answer | json | count
    of: list[str] | list[list[str]] | None = None
    value: str | None = None  # `number` y `answer` numérico
    key: str | None = None  # `answer`: clave de la línea final
    tol: float = 0.0  # `answer`: margen admitido en `value`
    path: str | None = None  # `json`: ruta («0.args.city», «items.sku=A1»); «» es la raíz
    equals: Any = None  # `json`: valor exacto (None exige null, no que falte la clave)
    length: int | None = None  # `json`: en vez de `equals`, nº de elementos o de claves
    whole: bool = False  # `json`: además, la respuesta entera es ese JSON y nada más
    min: int = 1  # `count`
    max: int | None = None  # `count`
    # Sobre el texto tal cual, distinguiendo mayúsculas y tildes (`regex`, `count`, `absent`).
    raw: bool = False
    near: list[str] | None = None  # `number`: anclas de asignación
    window: int = 64  # `number`: distancia máxima (chars) entre el número y el ancla
    pattern: str | None = None  # `regex`
    weight: float = 1.0
    label: str = ""  # descripción legible, para depurar el scorer


class Prompt(BaseModel):
    id: str
    name: str
    type: str
    system: str = ""
    prompt: str
    target_tokens: int = 256
    reference: str = ""
    # Dificultad declarada: easy | medium | hard | expert. Sirve para que la suite no se sature (una
    # batería donde todo el mundo saca 100 no informa) y para reportar la nota por tramos.
    difficulty: str = "medium"
    # SÚBELA cada vez que cambie el enunciado o el baremo. Se persiste con cada resultado:
    # comparar notas de versiones distintas del mismo prompt no significa nada.
    version: int = 1
    image: str | None = None  # filename (relativo a data/) de una imagen → prompt multimodal
    # Checklist de atributos verificables: lista de grupos de sinónimos. La calidad es la
    # fracción de grupos que aparecen en la respuesta. Útil para visión (ground-truth de la
    # imagen) y para cualquier tarea con hechos comprobables. Tiene prioridad sobre reference.
    keywords: list[list[str]] | None = None
    # Comprobaciones ponderadas (orden, asignación numérica, formato, ausencia de señuelos).
    # Tienen prioridad sobre `keywords`: son un superconjunto estricto de lo que aquellas miden.
    checks: list[Check] | None = None
    # Casos de prueba (aserciones Python) que se ejecutan contra el código del modelo. La
    # calidad es el % de casos que pasan. Mide si el código FUNCIONA, no su parecido textual.
    code_tests: list[str] | None = None
    # Fichero (en data/) con un contexto largo que se antepone al prompt. Para tests de
    # contexto largo / recuperación (needle-in-haystack) que estresan la ventana de contexto.
    context_file: str | None = None


def _prompt_user_text(prompt: Prompt) -> str:
    """Texto de usuario efectivo: si el prompt referencia un `context_file`, antepone su
    contenido (test de contexto largo). Si no, el prompt tal cual."""
    if not prompt.context_file:
        return prompt.prompt
    path = PROMPTS_FILE.parent / prompt.context_file
    try:
        return f"{path.read_text(encoding='utf-8')}\n\n{prompt.prompt}"
    except OSError:
        return prompt.prompt


def _image_b64(image: str) -> tuple[str, str]:
    """Devuelve (media_type, base64) de una imagen del directorio data/."""
    import base64
    import mimetypes

    path = image if Path(image).is_absolute() else str(PROMPTS_FILE.parent / image)
    mime = mimetypes.guess_type(path)[0] or "image/png"
    return mime, base64.b64encode(Path(path).read_bytes()).decode("ascii")


def _image_data_url(image: str) -> str:
    """Data URL base64 de una imagen del directorio data/ (formato OpenAI vision)."""
    mime, b64 = _image_b64(image)
    return f"data:{mime};base64,{b64}"


def _find_local_mmproj(folder: Path) -> Path | None:
    """Busca un GGUF de tipo mmproj (projector de visión) en la misma carpeta."""
    try:
        for f in sorted(folder.glob("*.gguf")):
            if "mmproj" in f.name.lower():
                return f
    except OSError:
        pass
    return None


# Cómo pedirle a cada motor que conteste sin razonar antes. Las pruebas dan entre 48 y 640
# tokens: MEDIDO en Qwen3-8B y Qwen3.5-0.8B, se gastaban enteros en el razonamiento y la
# respuesta llegaba vacía. A los que no saben razonar no les afecta.
_SIN_PLANTILLA = {"chat_template_kwargs": {"enable_thinking": False}}
NO_THINKING: dict[str, dict[str, Any]] = {
    "llamacpp": _SIN_PLANTILLA,
    "vllm": _SIN_PLANTILLA,
    "sglang": _SIN_PLANTILLA,
    "ollama": {"reasoning_effort": "none"},
}


def _build_chat_body(
    model_id_for_engine: str, prompt: Prompt, sampling: dict[str, Any]
) -> dict[str, Any]:
    """Construye el body de /v1/chat/completions. Si el prompt lleva imagen, el content
    del usuario es un array texto+imagen (formato OpenAI vision, que llama-server acepta
    arrancado con --mmproj). Extraído para poder testearlo sin red."""
    text = _prompt_user_text(prompt)
    if prompt.image:
        user_content: Any = [
            {"type": "text", "text": text},
            {"type": "image_url", "image_url": {"url": _image_data_url(prompt.image)}},
        ]
    else:
        user_content = text
    messages = [
        {"role": "system", "content": prompt.system} if prompt.system else None,
        {"role": "user", "content": user_content},
    ]
    return {
        "model": model_id_for_engine,
        "messages": [m for m in messages if m],
        "max_tokens": prompt.target_tokens,
        "stream": True,
        **sampling,
    }


@lru_cache(maxsize=1)
def load_prompts() -> list[Prompt]:
    raw = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
    return [Prompt.model_validate(p) for p in raw]


def get_prompt(prompt_id: str) -> Prompt | None:
    for p in load_prompts():
        if p.id == prompt_id:
            return p
    return None

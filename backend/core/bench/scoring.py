"""Scorers de calidad offline (Python puro, sin GPU/modelo/red). Movido tal cual de core/benchmark.py."""

from __future__ import annotations

import json
import re
from typing import Any

from loguru import logger

from core.bench.prompts import Check

# --- Scorer de calidad offline (Python puro, sin GPU/modelo/red: corre en cualquier PC) ---
# Basado en la respuesta de referencia: F1 de tokens recall-weighted + recall exacto de
# números (crítico en mates/razonamiento) + penalización de texto degenerado. Es la opción
# por defecto porque funciona en todo tipo de ordenadores; el LLM-judge es la mejora opcional.

_QUALITY_STOP = {
    "de",
    "la",
    "el",
    "en",
    "y",
    "a",
    "los",
    "las",
    "un",
    "una",
    "que",
    "es",
    "por",
    "con",
    "para",
    "su",
    "se",
    "del",
    "al",
    "lo",
    "como",
    "más",
    "o",
    "pero",
    "sus",
    "le",
    "ya",
    "este",
    "esta",
    "son",
    "cada",
    "paga",
    "total",
    "the",
    "a",
    "an",
    "of",
    "to",
    "and",
    "in",
    "is",
    "for",
    "on",
    "with",
    "as",
    "by",
    "that",
    "this",
    "are",
    "be",
    "it",
    "or",
    "from",
    "at",
}


def _q_tokens(text: str) -> list[str]:
    text = re.sub(r"[^\w\s.%+-]", " ", text.lower(), flags=re.UNICODE)
    return [t for t in text.split() if t]


def _q_content(toks: list[str]) -> list[str]:
    # Stem por prefijo (6 chars): casa inflexiones ES/EN sin dependencias
    # (energía/energético, regula/regulación, genera/generan). Números intactos.
    out = []
    for t in toks:
        if t in _QUALITY_STOP or not (len(t) > 2 or t.isdigit()):
            continue
        out.append(t if t.isdigit() else t[:6])
    return out


def _q_numbers(text: str) -> set[str]:
    out = set()
    for r in re.findall(r"\d[\d.,]*", text):
        digits = r.rstrip(".,").replace(".", "").replace(",", "")
        if digits:
            out.add(digits)
    return out


def _q_repetition_penalty(toks: list[str]) -> float:
    if len(toks) < 12:
        return 1.0
    bg = list(zip(toks, toks[1:]))
    if not bg:
        return 1.0
    uniq = len(set(bg)) / len(bg)
    return 1.0 if uniq >= 0.6 else max(0.3, uniq / 0.6)


def _q_fbeta(p: float, r: float, beta: float = 2.0) -> float:
    b2 = beta * beta
    denom = b2 * p + r
    return (1 + b2) * p * r / denom if denom > 0 else 0.0


def _q_norm(s: str) -> str:
    """Minúsculas + sin diacríticos, para casar 'círculo'/'circulo' y ES/EN."""
    import unicodedata

    return "".join(
        c for c in unicodedata.normalize("NFKD", s.lower()) if not unicodedata.combining(c)
    )


def _quality_keywords(output: str, groups: list[list[str]]) -> float:
    """Calidad 0-100 por checklist: fracción de grupos de sinónimos cuyo término aparece
    en la respuesta. Cada grupo es un atributo verificable (p.ej. un color o una forma de
    la imagen); basta con que el modelo mencione UNA de sus variantes.

    Casa por límite de palabra + prefijo (`\\bterm`): así "código" casa "códigos"/"codifica"
    (morfología) pero "500" NO casa dentro de "1500" (no inventa aciertos). Sin acentos, ES/EN.
    """
    if not groups:
        return 0.0
    low = _q_norm(output)
    hits = sum(
        1
        for group in groups
        if any(re.search(r"\b" + re.escape(_q_norm(term)), low) for term in group)
    )
    return round(hits / len(groups) * 100, 1)


def _num_spans(text: str, value: str) -> list[int]:
    """Posiciones donde `value` aparece como número COMPLETO en `text` (ya normalizado).

    Exige que no haya dígito ni separador de millares pegado a ningún lado: así "250" NO casa
    dentro de "2500" ni de "1250", pero sí en "250€", "250." o "(250)". Acepta el propio valor
    escrito con separadores ("1500" casa "1.500" y "1,500").
    """
    sep = r"[., ]?"
    body = sep.join(re.escape(c) for c in value)
    # Ni dígito ni separador-entre-dígitos pegado por delante/detrás.
    pat = rf"(?<![\d.,]){body}(?![\d]|[.,]\d)"
    return [m.start() for m in re.finditer(pat, text)]


# Adornos con los que los modelos envuelven una respuesta final: markdown y LaTeX.
_ADORNOS = re.compile(r"\\boxed|\\text|\\d?frac(?=\{)|\\[()\[\]]|[*_`$\"“”«»{}]")
_NUMERO = re.compile(r"[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*/\s*\d+)?")


def _final_answer(low: str, key: str) -> str | None:
    """Lo que sigue a la ÚLTIMA línea «key: …», sin adornos; None si no hay ninguna."""
    clave = re.escape(_q_norm(key))
    lineas = re.findall(
        rf"^[\s>#*_`$\-•]*{clave}[\s*_`]*[:=][ \t]*(.*)$", low, re.IGNORECASE | re.MULTILINE
    )
    if not lineas:
        return None
    # `\frac{3}{11}` es 3/11: la barra se repone antes de quitar las llaves.
    texto = re.sub(r"(\\d?frac\{[^{}]*\})\s*\{", r"\1/{", lineas[-1])
    return _ADORNOS.sub("", texto).strip().rstrip(".;, ").strip()


def _as_number(texto: str) -> float | None:
    """El número que da `texto`, o None si no da ninguno o da varios distintos."""
    # «12 * 3 = 36»: vale el resultado, no los operandos.
    valores = set()
    for m in _NUMERO.findall(texto.rsplit("=", 1)[-1]):
        num, _, den = m.replace("−", "-").replace(",", "").replace(" ", "").partition("/")
        if den and float(den) == 0:
            return None
        valores.add(float(num) / float(den) if den else float(num))
    return valores.pop() if len(valores) == 1 else None


# «a, b y c», «a, b, and c» y «a; b; c» son la misma lista.
_LISTA = re.compile(r"(?:\s*(?:[,;]|\band\b|\by\b)\s*)+")


def _answer_passes(check: Check, low: str) -> bool:
    dada = _final_answer(low, check.key or "")
    if not dada:
        return False
    # Una aclaración detrás de la respuesta no la estropea: «ruiz (memo 41)».
    escueta = re.split(r"\s+\(|\s+[-–—]\s+", dada, maxsplit=1)[0].strip()
    if check.value is not None:
        esperado = float(check.value)
        # «3/11 ≈ 0.2727»: el mismo valor dos veces no son dos candidatos.
        exacta = re.split(r"[≈~]", escueta, maxsplit=1)[0]
        return any(
            n is not None and abs(n - esperado) <= check.tol + 1e-9
            for n in map(_as_number, (dada, escueta, exacta))
        )
    aceptadas = {_q_norm(t) for t in (check.of or []) if isinstance(t, str)}
    # «The shape in C2 is a blue triangle» contesta bien: vale lo que sigue al último verbo.
    # «is not ruiz» deja «not ruiz», que no es la respuesta.
    frase = re.split(r"\b(?:is|are|was|were|es|son)\b", escueta)[-1].strip()
    candidatas = (dada, escueta, frase, re.sub(r"^(?:an?|the|el|la|los|las|un|una)\s+", "", frase))
    return any(_LISTA.sub(", ", c) in aceptadas for c in candidatas)


_NO_JSON = object()


def _parse_json(low: str) -> Any:
    """El primer objeto o lista JSON de la respuesta. Que venga entre vallas o con prosa lo
    castiga otra comprobación: aquí solo se mira si los datos están bien."""
    dec = json.JSONDecoder()
    for m in re.finditer(r"[\[{]", low):
        try:
            return dec.raw_decode(low, m.start())[0]
        except ValueError:
            continue
    return _NO_JSON


def _json_passes(check: Check, low: str) -> bool:
    dato = _parse_json(low)
    for paso in (check.path or "").split(".") if check.path else []:
        if isinstance(dato, dict) and paso.lower() in dato:
            dato = dato[paso.lower()]
        elif isinstance(dato, list) and paso.isdigit() and int(paso) < len(dato):
            dato = dato[int(paso)]
        elif isinstance(dato, list) and "=" in paso:
            campo, _, valor = _q_norm(paso).partition("=")
            iguales = [
                d for d in dato if isinstance(d, dict) and _q_norm(str(d.get(campo))) == valor
            ]
            if not iguales:
                return False
            dato = iguales[0]
        else:
            return False
    if dato is _NO_JSON:
        return False
    if check.length is not None:
        return isinstance(dato, list) and len(dato) == check.length
    # La respuesta llega en minúsculas y sin tildes: lo esperado, igual. `json.dumps`
    # distingue true de 1 y "5" de 5, que para Python son iguales o casi.
    esperado = json.loads(_q_norm(json.dumps(check.equals, ensure_ascii=False)))
    return _canon(dato) == _canon(esperado)


def _canon(dato: Any) -> str:
    def limpia(v: Any) -> Any:
        if isinstance(v, str):
            return " ".join(v.split())
        if isinstance(v, int | float) and not isinstance(v, bool):
            return round(float(v), 6)
        if isinstance(v, list):
            return [limpia(x) for x in v]
        if isinstance(v, dict):
            return {k: limpia(x) for k, x in v.items()}
        return v

    return json.dumps(limpia(dato), sort_keys=True)


def _check_passes(check: Check, low: str, raw: str | None = None) -> bool:
    """¿Se cumple una comprobación? `low` es la respuesta normalizada (minúsculas, sin tildes)
    y `raw` la original, para las comprobaciones que miran mayúsculas o tildes."""
    kind = check.kind
    if check.raw and raw is not None:
        low = raw
    flags = re.MULTILINE if check.raw else re.IGNORECASE | re.MULTILINE

    if kind == "answer":
        return _answer_passes(check, low)

    if kind == "json":
        return _json_passes(check, low)

    if kind == "count":
        try:
            n = len(re.findall(check.pattern or r"\S+", low, flags))
        except re.error:
            logger.warning(f"Invalid regex in check {check.label!r}: {check.pattern!r}")
            return False
        return check.min <= n and (check.max is None or n <= check.max)

    if kind == "any":
        terms = [t for t in (check.of or []) if isinstance(t, str)]
        return any(re.search(r"\b" + re.escape(_q_norm(t)), low) for t in terms)

    if kind == "absent":
        terms = [t for t in (check.of or []) if isinstance(t, str)]
        for t in terms:
            t = _q_norm(t)
            # Los señuelos numéricos se buscan como número completo: si el señuelo es 650,
            # que "6500" no lo dé por presente (ni al revés).
            hit = _num_spans(low, t) if t.replace(".", "").isdigit() else None
            if hit if hit is not None else re.search(r"\b" + re.escape(t), low):
                return False
        if check.pattern:
            try:
                if re.search(check.pattern, low, flags):
                    return False
            except re.error:
                logger.warning(f"Invalid regex in check {check.label!r}: {check.pattern!r}")
        return True

    if kind == "number":
        if not check.value:
            return False
        spans = _num_spans(low, _q_norm(check.value))
        if not spans:
            return False
        if not check.near:
            return True
        # ASIGNACIÓN: no basta con que el ancla esté cerca — entre el ancla y el número no
        # puede haber NINGÚN otro dígito. Si no, en una línea compacta como
        # "Ana=880, Bea=640, Carlos=440" el 880 tendría "carlos" a 19 caracteres y una
        # asignación cruzada puntuaría como correcta (falso positivo MEDIDO en el diseño).
        anchors = [_q_norm(a) for a in check.near]
        for pos in spans:
            fin = pos + len(_q_norm(check.value))
            for a in anchors:
                for m in re.finditer(r"\b" + re.escape(a), low):
                    if m.end() <= pos:
                        entre, dist = low[m.end() : pos], pos - m.end()
                    elif m.start() >= fin:
                        entre, dist = low[fin : m.start()], m.start() - fin
                    else:
                        continue
                    if dist <= check.window and not re.search(r"\d", entre):
                        return True
        return False

    if kind == "order":
        groups = [g for g in (check.of or []) if isinstance(g, list)]
        if not groups:
            return False
        posiciones = []
        for group in groups:
            encontrados = [
                m.start()
                for term in group
                if (m := re.search(r"\b" + re.escape(_q_norm(term)), low))
            ]
            if not encontrados:
                return False
            posiciones.append(min(encontrados))
        return posiciones == sorted(posiciones)

    if kind == "regex":
        if not check.pattern:
            return False
        try:
            # MULTILINE: los patrones de formato anclan en `^` para exigir que la respuesta
            # empiece una LÍNEA con lo pedido ("1: Canberra"), no que lo diga por ahí suelto.
            return re.search(check.pattern, low, flags) is not None
        except re.error:
            logger.warning(f"Invalid regex in check {check.label!r}: {check.pattern!r}")
            return False

    logger.warning(f"Unknown check kind {kind!r} in {check.label!r}")
    return False


def _quality_checks(output: str, checks: list[Check]) -> float:
    """Calidad 0-100 = fracción PONDERADA de comprobaciones superadas.

    A diferencia del checklist de keywords, aquí una respuesta puede fallar por decir lo
    correcto de forma incorrecta (orden equivocado, cantidad asignada a quien no es, formato
    que no se pidió) o por añadir algo que no debía (`absent`).
    """
    if not checks:
        return 0.0
    low = _q_norm(output)
    total = sum(c.weight for c in checks if c.weight > 0)
    if total <= 0:
        return 0.0
    pasan = [c for c in checks if c.weight > 0 and _check_passes(c, low, output)]
    # Las comprobaciones `absent` («no inventes esto») se cumplen SOLAS con el silencio: una
    # respuesta vacía sacaba 62,5 en el prompt de no-alucinar (cazado por su propio test).
    # No se cobra por lo que no has dicho si no has acertado NADA de lo que sí había que decir.
    if not any(c.kind != "absent" for c in pasan):
        return 0.0
    got = sum(c.weight for c in pasan)
    return round(got / total * 100, 1)


def _failed_checks(output: str, checks: list[Check]) -> list[str]:
    """Etiquetas de las comprobaciones NO superadas — para explicar la nota en la UI/logs."""
    low = _q_norm(output)
    return [c.label or c.kind for c in checks if not _check_passes(c, low, output)]


def _quality_heuristic(output: str, ref: str) -> float:
    """Calidad 0-100 offline. Con referencia: cobertura de datos clave (F1 recall-weighted
    + números). Sin referencia: proxy por longitud y no-degeneración (cap 70, no afirma
    corrección). Para juicio fiable de tareas abiertas, usar el LLM-judge."""
    out = output.strip()
    if not out:
        return 0.0
    out_toks = _q_tokens(out)
    rep = _q_repetition_penalty(out_toks)

    if not ref.strip():
        # Sin referencia no se puede medir corrección sin un LLM: proxy honesto.
        return round(min(70.0, 70.0 * min(1.0, len(out) / 300.0)) * rep, 1)

    out_c, ref_c = _q_content(out_toks), _q_content(_q_tokens(ref))
    out_set, ref_set = set(out_c), set(ref_c)
    overlap = out_set & ref_set
    recall = len(overlap) / len(ref_set) if ref_set else 0.0
    precision = len(overlap) / len(out_set) if out_set else 0.0
    f = _q_fbeta(precision, recall, beta=2.0)

    bg_ref = set(zip(ref_c, ref_c[1:]))
    bg_recall = len(set(zip(out_c, out_c[1:])) & bg_ref) / len(bg_ref) if bg_ref else 0.0

    ref_nums = _q_numbers(ref)
    if ref_nums:
        num_recall = len(ref_nums & _q_numbers(out)) / len(ref_nums)
        base = 0.5 * num_recall + 0.35 * f + 0.15 * bg_recall
    else:
        base = 0.8 * f + 0.2 * bg_recall

    return round(min(100.0, 100.0 * base * rep), 1)

"""Scorers de calidad offline (Python puro, sin GPU/modelo/red). Movido tal cual de core/benchmark.py."""

from __future__ import annotations

import re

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


def _check_passes(check: Check, low: str) -> bool:
    """¿Se cumple una comprobación sobre la respuesta ya normalizada (minúsculas, sin tildes)?"""
    kind = check.kind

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
                if re.search(check.pattern, low, re.IGNORECASE | re.MULTILINE):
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
            return re.search(check.pattern, low, re.IGNORECASE | re.MULTILINE) is not None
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
    pasan = [c for c in checks if c.weight > 0 and _check_passes(c, low)]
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
    return [c.label or c.kind for c in checks if not _check_passes(c, low)]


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

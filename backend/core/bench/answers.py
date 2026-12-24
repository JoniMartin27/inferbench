"""Respuesta final bajo una clave («Q1: 42»): encontrarla y decidir si es la correcta.

Dos errores que se pagan igual de caros: suspender a quien acierta con otra forma de escribirlo
(«Three», «\\frac{14}{33} \\approx 0.42», una frase entera) y aprobar a quien no se moja («3 (or 4)»).
Todo trabaja sobre texto ya normalizado (minúsculas, sin tildes) y línea a línea, con la línea
recortada: lo que devuelve un modelo roto no puede atascar una expresión regular.
"""

from __future__ import annotations

import re

MAX_LINEA = 500

# Adornos con los que los modelos envuelven una respuesta: markdown y LaTeX.
_ADORNOS = re.compile(r"\\boxed|\\text|\\[()\[\],;! ]|[*_`$\"“”«»{}]")
_NUMERO = re.compile(r"[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*/\s*\d+)?")
_HORA = re.compile(r"(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])\s*([ap])?\.?(?:m\b)?")
_PALABRAS = {
    w: float(n)
    for n, w in enumerate(
        "zero one two three four five six seven eight nine ten eleven twelve".split()
    )
}
# «42 million» no es 42, ni «forty-two» es 2.
_MAGNITUD = re.compile(
    r"\b(?:hundreds?|thousands?|millions?|billions?|dozens?|\w+teen|"
    r"(?:twen|thir|for|fif|six|seven|eigh|nine)ty)\b|\d\s*k\b"
)
# No mojarse o negar: lo que acompaña a la respuesta la anula.
_DUDA = re.compile(
    r"\b(?:or|not|nor|never|neither|either|maybe|perhaps|possibly|probably|doubt\w*|wrong|"
    r"incorrect|false|unsure|unless|except|cannot|(?:rather|other) than|at least|at most)\b|n['’]t\b|"
    r"\b(?:(?:more|less|greater|fewer|higher|lower) than|before|after|around|over|under) [-−]?\d"
)
_OTRO_CANDIDATO = re.compile(
    r"^\W*or\b|\bor \S+$|\b(?:maybe|perhaps|possibly|unsure|not sure|wrong|incorrect)\b"
)
_EXPLICACION = re.compile(
    r"[,;:]?\s+(?:because|since|as|so|which|who|replacing|after|due to|given)\b"
    r"|,\s+(?=(?:he|she|it|they|there)\b)"
)
# «a, b y c», «a, b, and c» y «a; b; c» son la misma lista.
_LISTA = re.compile(r"(?:\s*(?:[,;]|\band\b|\by\b)\s*)+")
_VERBO = re.compile(r"\b(?:is|are|was|were|holds?|contains?|equals?|es|son)\b")
_ARTICULO = re.compile(
    r"^(?:only |just )?(?:(?:an?|the|one|1|el|la|los|las|un|una) )?(?:\w+['’]s )?"
)


def _limpia(texto: str) -> str:
    texto = re.sub(r"\\[td]?frac ?\{([^{}]*)\} ?\{([^{}]*)\}", r"\1/\2", texto)
    texto = re.sub(r"\\[td]?frac ?(\d) ?(\d)", r"\1/\2", texto)
    texto = re.sub(r"\\(?:approx|simeq|sim)(?![a-z])", "≈", texto).replace("⁄", "/")
    return " ".join(_ADORNOS.sub("", texto).split()).rstrip(".;, ").strip()


def final_answers(low: str, claves: list[str]) -> dict[str, str]:
    """La respuesta de cada clave: manda la ÚLTIMA línea que la lleva.

    Si no hay ninguna clave y las líneas son tantas como preguntas, valen por orden: leer bien
    un tique y no escribir «Q1:» no es no saber leer un tique.
    """
    lineas = [" ".join(x[: MAX_LINEA * 4].split())[:MAX_LINEA] for x in low.splitlines()]
    lineas = [x for x in lineas if x]
    alternativas = "|".join(re.escape(k.lower()) for k in claves)
    patron = re.compile(rf"^[ >#*_`$\-•]*({alternativas})[ *_`]*[:=](.*)$")
    de = {k.lower(): k for k in claves}
    halladas: dict[str, str] = {}
    for linea in lineas:
        if m := patron.match(linea):
            halladas[de[m[1]]] = _limpia(m[2])
    if halladas or len(claves) < 2:
        return halladas
    for i in range(len(lineas) - 1, -1, -1):
        if re.fullmatch(r"\W*(?:final )?answers?\W*", lineas[i]):
            lineas = lineas[i + 1 :]
            break
    if len(lineas) != len(claves):
        return {}
    sueltas = (re.sub(r"^(?:\d{1,2}[.):]|[-•*]) ", "", x) for x in lineas)
    return {k: _limpia(x) for k, x in zip(claves, sueltas)}


def _separa(dada: str) -> tuple[str, str]:
    """(respuesta, aclaración): «ruiz (memo 41)», «42 - six times seven», «father, because…»."""
    m = re.match(r"^(.*[^\s*+/=−-])\s+\(([^()]*)\)$", dada)
    if m:
        return m[1], m[2]
    m = re.match(r"^(.*?\S)\s+[-–—]\s+([^\d=][^=]*)$", dada)
    if m:
        return m[1], m[2]
    # «mar, 420»: la cifra que justifica. «3, 4» son dos candidatos.
    m = re.match(r"^([^\d,]+),\s+(\d.*)$", dada)
    if m:
        return m[1], ""
    # Detrás de un «because» se puede nombrar a los demás sin estar dudando.
    return _EXPLICACION.split(dada, maxsplit=1)[0].strip(), ""


def _numero(texto: str) -> float | None:
    """El número que da `texto`, o None si no da ninguno o da varios distintos."""
    if _MAGNITUD.search(texto):
        return None
    valores = set()
    for m in _NUMERO.findall(texto):
        num, _, den = m.replace("−", "-").replace(",", "").replace(" ", "").partition("/")
        if den and float(den) == 0:
            return None
        valores.add(float(num) / float(den) if den else float(num))
    if not valores:
        valores = {_PALABRAS[p] for p in re.findall(r"[a-z]+", texto) if p in _PALABRAS}
    return valores.pop() if len(valores) == 1 else None


def _da_el_valor(texto: str, esperado: float, tol: float) -> bool:
    entero = esperado == int(esperado)
    # «14/33 or 0.4242» es la misma cifra dos veces; «41 or 42», no mojarse.
    sin_o = texto if entero else re.sub(r"\bor\b", "≈", texto)
    if _DUDA.search(sin_o):
        return False
    valores = []
    for parte in re.split(r"≈|~|\bapprox\w*\.?", sin_o):
        if not parte.strip():
            continue
        # «6 * 7 = 42» y «42 = 6 * 7»: vale el lado que es un solo número.
        lados = parte.split("=")
        n = _numero(lados[-1])
        valores.append(_numero(lados[0]) if n is None and len(lados) > 1 else n)
    if not valores or None in valores:
        return False
    margen = max(tol, abs(esperado) * 0.01)
    return any(abs(v - esperado) <= tol + 1e-9 for v in valores) and all(
        abs(v - esperado) <= margen + 1e-9 for v in valores
    )


def _horas(texto: str) -> set[int]:
    """Minutos desde medianoche de cada hora que aparece."""
    halladas = set()
    for h, m, ap in _HORA.findall(texto):
        hora = int(h)
        if ap:
            hora = hora % 12 + (12 if ap == "p" else 0)
        halladas.add(hora * 60 + int(m))
    return halladas


def _elementos(texto: str) -> list[str]:
    # En una lista se mira quién está: el orden es presentación, no razonamiento.
    return sorted(x for x in _LISTA.split(texto) if x)


def is_correct(dada: str, aceptadas: list[str], valor: str | None = None, tol: float = 0.0) -> bool:
    """¿`dada` es la respuesta? `aceptadas` va ya normalizado; `valor` manda si está."""
    if not dada:
        return False
    if dada in aceptadas:
        return True
    principal, aclaracion = _separa(dada)
    if _OTRO_CANDIDATO.search(aclaracion):
        return False
    if valor is not None:
        return _da_el_valor(principal, float(valor), tol)

    horas = [a for a in aceptadas if re.fullmatch(r"\d{1,2}:\d{2}", a)]
    if horas:
        return _horas(principal) == _horas(horas[0]) and not _DUDA.search(principal)

    frase = _VERBO.split(principal)[-1].strip()
    for c in (principal, frase, _ARTICULO.sub("", principal), _ARTICULO.sub("", frase)):
        if c and any(_elementos(c) == _elementos(a) for a in aceptadas):
            # «boris or it is ada», «i doubt it is lyon»: el resto de la línea la desmiente.
            return not _DUDA.search(principal[: principal.rfind(c)])
    return False

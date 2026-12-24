"""Genera data/context_haystack.txt: un documento largo (~4k tokens) con datos escondidos.

Es el "needle in a haystack" de los prompts `long-context` y `long-context-count`. Un único
needle con un código opaco se resolvía casando una cadena, y el historial real lo confirmaba:
6 resultados, 83% en el techo y solo DOS notas posibles (0 o 100) — un prompt así no ordena
modelos, solo dice "sí/no". Esta versión mete tres dificultades reales:

  1. TRES códigos, no uno: dos anulados (uno revocado, otro caducado) y uno ACTIVO. Casar
     "el código" ya no basta: hay que leer el estado de cada uno y elegir.
  2. El código bueno vive DESPUÉS de los señuelos y del centro del documento, donde más
     cuesta (los señuelos aparecen antes: quien se quede con el primero, falla).
  3. Un conteo agregado: exactamente 7 registros marcados INCIDENT, con 100+ registros que
     dicen "no notable incidents". Quien busque la palabra "incident" cuenta de más.

Genera también data/context_memos.txt, para `long-context-multihop` y `long-context-updates`: los
memorandos de un año en los que cada dato cambia, se anula o se sustituye más adelante. Ahí
localizar una frase no sirve de nada: hay que quedarse con el estado final y encadenar varios
hechos (persona → equipo → edificio → responsable), cada uno en un memorando distinto.

Determinista, sin dependencias. Cuerpo en inglés (producto english-first).

  python scripts/make_context_test.py
"""

from __future__ import annotations

from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "context_haystack.txt"
OUT_MEMOS = OUT.with_name("context_memos.txt")

SECTORS = [
    "north",
    "south",
    "east",
    "west",
    "central",
    "logistics",
    "mining",
    "textile",
    "naval",
    "agricultural",
    "chemical",
    "solar",
    "wind",
    "port",
]
STATUS = ["nominal", "elevated", "reduced", "stable", "moderate", "sustained"]

N_RECORDS = 120
# Los tres códigos. El ACTIVO va después de los dos anulados y pasado el centro del documento.
REVOKED_LINE, EXPIRED_LINE, ACTIVE_LINE = 21, 46, 87
# Registros marcados como incidente. Son 7: la respuesta del prompt de conteo.
INCIDENT_LINES = [12, 29, 38, 55, 64, 91, 108]

N_MEMOS = 136
# Memorandos que cuentan. El resto son relleno que habla de otros equipos y proyectos.
MEMOS = {
    8: "Team Falcon is based in Harbor House from today.",
    12: "Project Aurora is approved with a budget of 40,000 euros.",
    16: "Project Basalt is approved with a budget of 62,000 euros.",
    18: "Irene Salas joins the company as a member of team Falcon.",
    22: "Marco Dietz joins team Heron.",
    26: "Tomas Vidal takes charge of Harbor House.",
    30: "Project Cobalt is approved with a budget of 30,000 euros.",
    32: "Project Drift is approved with a budget of 25,000 euros.",
    34: "Team Heron is based in Mill Court from today.",
    38: "The budget of project Aurora is increased by 15,000 euros.",
    40: "Pavel Roth takes charge of Mill Court.",
    44: "Irene Salas leaves team Falcon and moves to team Heron, effective today.",
    50: "Yara Costa joins team Heron.",
    54: "Lena Brandt takes charge of Quarry Block.",
    62: "Team Heron will move from Mill Court to Quarry Block at the end of the month.",
    66: "The budget of project Basalt is raised to 75,000 euros.",
    74: "The current budget of project Aurora is cut by 10%.",
    82: "12,000 euros are transferred from the budget of project Cobalt to that of project Drift.",
    88: "Oskar Nyberg replaces Lena Brandt in charge of Quarry Block.",
    94: "Memo 66 is void: it was issued by mistake and never took effect.",
    98: "Marco Dietz leaves team Heron and moves to team Falcon.",
    100: "The finance committee discussed raising project Aurora to 90,000 euros. No decision was made.",
    104: "Memo 62 is cancelled. The move never took place and the team stays where it was.",
    110: "Projects Cobalt and Drift are merged under the name Cobalt, with the sum of both budgets.",
    116: "Pavel Roth goes on leave. Sonia Akerman replaces him in all his duties until further notice.",
    122: "Bruno Leal joins team Heron.",
    128: "Irene Salas gave a talk to team Falcon about her first months there. She remains on her team.",
}
FILLER = [
    "The {a} lift in {b} will be out of service on {d} for its yearly inspection. Staff should use "
    "the stairs or the goods lift, and visitors must be met at the front desk as usual.",
    "Team {t} finished the quarterly stock count in {b} without differences. The next count is "
    "planned for {d}, and no changes to the procedure are expected before then.",
    "The canteen in {b} will open half an hour later on {d}. The menu, the prices and the rota for "
    "the coffee machines on the {a} floor stay exactly as they were.",
    "Project {p} passed its regular review. The committee asked team {t} for a short summary by "
    "{d}, with no changes to its scope, its people or its money.",
    "The parking area on the {a} side of {b} will be repainted on {d}. Cars left there overnight "
    "will be moved, and the bicycle racks can be used as normal.",
]
SIDES = ["north", "south", "east", "west", "first", "second", "third"]
OTHER_BUILDINGS = ["Copper Yard", "Linden Hall", "Station Annex"]
OTHER_TEAMS = ["Kestrel", "Osprey", "Plover"]
OTHER_PROJECTS = ["Ember", "Fjord", "Granite"]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]


def write_memos() -> None:
    lines = []
    for i in range(1, N_MEMOS + 1):
        body = MEMOS.get(i) or FILLER[i % len(FILLER)].format(
            a=SIDES[(i * 3) % len(SIDES)],
            b=OTHER_BUILDINGS[(i * 2) % len(OTHER_BUILDINGS)],
            d=WEEKDAYS[(i * 7) % len(WEEKDAYS)],
            t=OTHER_TEAMS[(i // 2) % len(OTHER_TEAMS)],
            p=OTHER_PROJECTS[(i // 3) % len(OTHER_PROJECTS)],
        )
        lines.append(f"Memo {i}. {body}")
    OUT_MEMOS.write_text("\n".join(lines) + "\n", encoding="utf-8")
    words = sum(len(line.split()) for line in lines)
    print(f"Wrote {OUT_MEMOS} ({len(lines)} memos, ~{int(words * 1.4)} tokens)")


def main() -> None:
    write_memos()
    lines = []
    for i in range(1, N_RECORDS + 1):
        sector = SECTORS[i % len(SECTORS)]
        status = STATUS[(i * 7) % len(STATUS)]
        lines.append(
            f"Record {i:03d}: the {sector} sector reports {status} activity on shift "
            f"{i % 4 + 1}. Output within the expected margins and no notable incidents "
            f"to flag for the plant's daily operations report."
        )

    # Señuelo 1: código revocado (aparece el PRIMERO — quien se quede con el primero, falla).
    lines[REVOKED_LINE] = (
        f"Record {REVOKED_LINE + 1:03d}: NOTICE - the access code BRONCE-1188 was REVOKED "
        "after the February audit and must no longer be used by any operator."
    )
    # Señuelo 2: código caducado.
    lines[EXPIRED_LINE] = (
        f"Record {EXPIRED_LINE + 1:03d}: NOTICE - the temporary access code VERDE-2051 "
        "EXPIRED at the end of the last quarter and grants no access to the central system."
    )
    # El bueno: el único ACTIVO, enterrado pasada la mitad del documento.
    lines[ACTIVE_LINE] = (
        f"Record {ACTIVE_LINE + 1:03d}: NOTICE - the ACTIVE access code for the central "
        "system is AZUL-4729. It is the only valid code and replaces every earlier one."
    )
    # Los 7 incidentes reales, para el prompt de conteo agregado.
    for n, idx in enumerate(INCIDENT_LINES, start=1):
        sector = SECTORS[(idx + 1) % len(SECTORS)]
        lines[idx] = (
            f"Record {idx + 1:03d}: INCIDENT - the {sector} sector halted the line for "
            f"{n * 5} minutes after a pressure alarm. Logged as incident number {n} of the month."
        )

    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    words = sum(len(line.split()) for line in lines)
    print(f"Wrote {OUT} ({OUT.stat().st_size} bytes, ~{words} words / ~{int(words * 1.4)} tokens)")
    print(
        f"  active code AZUL-4729 at line {ACTIVE_LINE + 1}, decoys at "
        f"{REVOKED_LINE + 1} (revoked) and {EXPIRED_LINE + 1} (expired)"
    )
    print(f"  {len(INCIDENT_LINES)} INCIDENT records: {[i + 1 for i in INCIDENT_LINES]}")


if __name__ == "__main__":
    main()

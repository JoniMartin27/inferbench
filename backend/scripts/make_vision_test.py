"""Genera las imágenes de prueba para el benchmark multimodal (sin dependencias — solo
zlib+struct de la stdlib). Cada imagen tiene un ground-truth conocido para puntuar la
respuesta del modelo de visión con un checklist de atributos (ver data/prompts.json):

  data/vision_scene.png  — 3 figuras de 3 colores (círculo rojo, cuadrado azul,
                           triángulo verde): prueba reconocimiento de forma+color y conteo.
  data/vision_count.png  — 4 círculos naranjas en rejilla 2×2: prueba conteo.
  data/vision_chart.png  — gráfico de barras con ejes y sin cifras sobre las barras: hay que
                           leer cada valor contra la escala.
  data/vision_receipt.png — tique con texto pequeño y el cambio mal calculado: leer y razonar.
  data/vision_grid.png   — rejilla 4×4 rotulada, con huecos: posiciones relativas.

  python scripts/make_vision_test.py
"""

from __future__ import annotations

import struct
import zlib
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
WHITE, BLACK, GRAY = (255, 255, 255), (25, 25, 25), (205, 205, 205)
RED, BLUE, GREEN, ORANGE = (220, 40, 40), (40, 70, 210), (40, 175, 70), (240, 140, 30)

# Letra de 5×7 puntos: una fila por número, el bit alto a la izquierda. Solo lo que se usa.
FONT = {
    "0": (14, 17, 19, 21, 25, 17, 14),
    "1": (4, 12, 4, 4, 4, 4, 14),
    "2": (14, 17, 1, 2, 4, 8, 31),
    "3": (31, 2, 4, 2, 1, 17, 14),
    "4": (2, 6, 10, 18, 31, 2, 2),
    "5": (31, 16, 30, 1, 1, 17, 14),
    "6": (6, 8, 16, 30, 17, 17, 14),
    "7": (31, 1, 2, 4, 8, 8, 8),
    "8": (14, 17, 17, 14, 17, 17, 14),
    "9": (14, 17, 17, 15, 1, 2, 12),
    "A": (14, 17, 17, 31, 17, 17, 17),
    "B": (30, 17, 17, 30, 17, 17, 30),
    "C": (14, 17, 16, 16, 16, 17, 14),
    "D": (28, 18, 17, 17, 17, 18, 28),
    "E": (31, 16, 16, 30, 16, 16, 31),
    "F": (31, 16, 16, 30, 16, 16, 16),
    "G": (14, 17, 16, 23, 17, 17, 15),
    "H": (17, 17, 17, 31, 17, 17, 17),
    "I": (14, 4, 4, 4, 4, 4, 14),
    "J": (7, 2, 2, 2, 2, 18, 12),
    "K": (17, 18, 20, 24, 20, 18, 17),
    "L": (16, 16, 16, 16, 16, 16, 31),
    "M": (17, 27, 21, 21, 17, 17, 17),
    "N": (17, 17, 25, 21, 19, 17, 17),
    "O": (14, 17, 17, 17, 17, 17, 14),
    "P": (30, 17, 17, 30, 16, 16, 16),
    "R": (30, 17, 17, 30, 20, 18, 17),
    "S": (15, 16, 16, 14, 1, 1, 30),
    "T": (31, 4, 4, 4, 4, 4, 4),
    "U": (17, 17, 17, 17, 17, 17, 14),
    "V": (17, 17, 17, 17, 17, 10, 4),
    "Y": (17, 17, 17, 10, 4, 4, 4),
    ".": (0, 0, 0, 0, 0, 12, 12),
    "-": (0, 0, 0, 31, 0, 0, 0),
    " ": (0,) * 7,
}

# Lo que se dibuja: los tests comprueban contra esto las respuestas que da por buenas el baremo.
CHART = {"JAN": 35, "FEB": 50, "MAR": 20, "APR": 45, "MAY": 60, "JUN": 30}
RECEIPT = [
    ("COFFEE  2", "3.60"),
    ("TOAST   1", "2.40"),
    ("JUICE   3", "7.50"),
    ("SUBTOTAL", "13.50"),
    ("DISCOUNT", "-1.50"),
    ("TOTAL", "12.00"),
    ("PAID", "20.00"),
    ("CHANGE", "7.00"),  # mal a propósito
]
GRID = {
    "A1": (RED, "circle"),
    "A3": (GREEN, "triangle"),
    "B2": (GREEN, "square"),
    "B3": (RED, "circle"),
    "C1": (BLUE, "circle"),
    "C2": (BLUE, "triangle"),
    "C4": (RED, "square"),
    "D2": (ORANGE, "circle"),
    "D4": (BLUE, "square"),
}


# ---- toolkit de dibujo sobre un buffer RGB plano (índice (y*W+x)*3) ----
def canvas(w: int, h: int, bg=WHITE) -> bytearray:
    return bytearray(bytes(bg) * (w * h))


def _put(buf: bytearray, w: int, x: int, y: int, color) -> None:
    i = (y * w + x) * 3
    buf[i : i + 3] = bytes(color)


def circle(buf: bytearray, w: int, h: int, cx: int, cy: int, r: int, color) -> None:
    for y in range(max(0, cy - r), min(h, cy + r + 1)):
        for x in range(max(0, cx - r), min(w, cx + r + 1)):
            if (x - cx) ** 2 + (y - cy) ** 2 <= r * r:
                _put(buf, w, x, y, color)


def rect(buf: bytearray, w: int, h: int, x0: int, y0: int, x1: int, y1: int, color) -> None:
    for y in range(max(0, y0), min(h, y1)):
        for x in range(max(0, x0), min(w, x1)):
            _put(buf, w, x, y, color)


def triangle(buf: bytearray, w: int, h: int, p0, p1, p2, color) -> None:
    xs, ys = (p0[0], p1[0], p2[0]), (p0[1], p1[1], p2[1])

    def edge(a, b, p):
        return (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1])

    for y in range(max(0, min(ys)), min(h, max(ys) + 1)):
        for x in range(max(0, min(xs)), min(w, max(xs) + 1)):
            p = (x, y)
            d1, d2, d3 = edge(p0, p1, p), edge(p1, p2, p), edge(p2, p0, p)
            inside = not (((d1 < 0) or (d2 < 0) or (d3 < 0)) and ((d1 > 0) or (d2 > 0) or (d3 > 0)))
            if inside:
                _put(buf, w, x, y, color)


def text(buf: bytearray, w: int, h: int, x: int, y: int, txt: str, size: int = 2) -> None:
    for char in txt:
        for fila, bits in enumerate(FONT[char]):
            for col in range(5):
                if bits >> (4 - col) & 1:
                    px, py = x + col * size, y + fila * size
                    rect(buf, w, h, px, py, px + size, py + size, BLACK)
        x += 6 * size


def make_chart() -> None:
    w, h = 640, 440
    x0, y0, alto, tope = 80, 380, 320, 70  # origen de los ejes y escala vertical
    buf = canvas(w, h)
    text(buf, w, h, 200, 14, "UNITS PER MONTH", 3)
    for v in range(0, tope + 1, 10):
        y = y0 - v * alto // tope
        rect(buf, w, h, x0, y, w - 20, y + 1, GRAY)
        text(buf, w, h, x0 - 40, y - 7, f"{v:>2}")
    for i, (mes, v) in enumerate(CHART.items()):
        x = x0 + 25 + i * 88
        rect(buf, w, h, x, y0 - v * alto // tope, x + 50, y0, BLUE)
        text(buf, w, h, x + 7, y0 + 14, mes)
    rect(buf, w, h, x0, y0 - alto, x0 + 2, y0, BLACK)
    rect(buf, w, h, x0, y0, w - 20, y0 + 2, BLACK)
    write_png(DATA / "vision_chart.png", w, h, buf)


def make_receipt() -> None:
    w, h = 460, 520
    buf = canvas(w, h)
    text(buf, w, h, 110, 24, "CAFE LUNA", 4)
    text(buf, w, h, 40, 76, "TICKET 4082")
    y = 120
    for concepto, importe in RECEIPT:
        if concepto == "SUBTOTAL":
            rect(buf, w, h, 40, y - 8, w - 40, y - 6, BLACK)
            y += 10
        text(buf, w, h, 40, y, concepto)
        text(buf, w, h, w - 40 - 12 * len(importe), y, importe)
        y += 38
    write_png(DATA / "vision_receipt.png", w, h, buf)


def make_grid() -> None:
    w, h, x0, y0, lado = 480, 480, 60, 60, 100
    buf = canvas(w, h)
    for i in range(5):
        rect(buf, w, h, x0, y0 + i * lado, x0 + 4 * lado + 2, y0 + i * lado + 2, BLACK)
        rect(buf, w, h, x0 + i * lado, y0, x0 + i * lado + 2, y0 + 4 * lado + 2, BLACK)
    for i in range(4):
        text(buf, w, h, x0 + i * lado + 43, 24, "1234"[i], 3)
        text(buf, w, h, 24, y0 + i * lado + 40, "ABCD"[i], 3)
    for celda, (color, forma) in GRID.items():
        cx = x0 + "1234".index(celda[1]) * lado + 51
        cy = y0 + "ABCD".index(celda[0]) * lado + 51
        if forma == "circle":
            circle(buf, w, h, cx, cy, 32, color)
        elif forma == "square":
            rect(buf, w, h, cx - 30, cy - 30, cx + 30, cy + 30, color)
        else:
            triangle(buf, w, h, (cx, cy - 34), (cx - 36, cy + 30), (cx + 36, cy + 30), color)
    write_png(DATA / "vision_grid.png", w, h, buf)


def write_png(path: Path, w: int, h: int, buf: bytearray) -> None:
    raw = bytearray()
    for y in range(h):
        raw.append(0)  # byte de filtro "None" por fila
        raw += buf[y * w * 3 : (y + 1) * w * 3]

    def chunk(typ: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + typ
            + data
            + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)  # 8-bit RGB
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)
    print(f"Escrito {path} ({path.stat().st_size} bytes)")


def main() -> None:
    W = H = 256

    # Escena: 3 figuras, 3 colores → reconocimiento forma+color y conteo (=3)
    scene = canvas(W, H)
    circle(scene, W, H, 66, 70, 44, RED)  # círculo rojo, arriba-izquierda
    rect(scene, W, H, 150, 26, 232, 108, BLUE)  # cuadrado azul, arriba-derecha
    triangle(scene, W, H, (128, 138), (84, 226), (172, 226), GREEN)  # triángulo verde, abajo
    write_png(DATA / "vision_scene.png", W, H, scene)

    # Conteo: 4 círculos naranjas en rejilla 2×2
    count = canvas(W, H)
    for cx, cy in ((75, 75), (181, 75), (75, 181), (181, 181)):
        circle(count, W, H, cx, cy, 38, ORANGE)
    write_png(DATA / "vision_count.png", W, H, count)

    make_chart()
    make_receipt()
    make_grid()


if __name__ == "__main__":
    main()

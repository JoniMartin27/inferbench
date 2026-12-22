// Contraste WCAG 2.2 AA de los tokens, en los dos temas. Se leen del CSS, no se copian.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");

function theme(name) {
  const start = css.indexOf(`:root[data-theme="${name}"]`);
  assert.ok(start >= 0, `no está el tema ${name}`);
  const block = css.slice(css.indexOf("{", start), css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]),
  );
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ["bg", "surface", "surface-2"];
// [color, fondos sobre los que se usa, mínimo]
const PAIRS = [
  ["text", SURFACES, 4.5],
  ["muted", SURFACES, 4.5],
  ["accent-text", [...SURFACES, "accent-soft"], 4.5],
  ["ok", [...SURFACES, "ok-soft"], 4.5],
  ["warn", [...SURFACES, "warn-soft"], 4.5],
  ["bad", [...SURFACES, "bad-soft"], 4.5],
  ["text", ["accent-soft", "ok-soft", "warn-soft", "bad-soft"], 4.5],
  ["on-accent", ["accent", "accent-hover"], 4.5],
  // Bordes de controles y foco: 3:1 (criterio 1.4.11).
  ["control", SURFACES, 3],
  ["focus", SURFACES, 3],
];

for (const name of ["dark", "light"]) {
  test(`contraste del tema ${name}`, () => {
    const t = theme(name);
    for (const [fg, backgrounds, min] of PAIRS) {
      for (const bg of backgrounds) {
        assert.ok(t[fg] && t[bg], `falta --${t[fg] ? bg : fg} en ${name}`);
        const ratio = contrast(t[fg], t[bg]);
        assert.ok(ratio >= min, `--${fg} sobre --${bg}: ${ratio.toFixed(2)} < ${min}`);
      }
    }
  });
}

test("los dos temas definen los mismos tokens", () => {
  assert.deepEqual(Object.keys(theme("dark")).sort(), Object.keys(theme("light")).sort());
});

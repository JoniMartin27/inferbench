/** @type {import('tailwindcss').Config} */
// Los colores y tamaños SUSTITUYEN a los de Tailwind (theme, no extend): así no se puede
// escribir un color suelto (`text-slate-600`) ni un texto por debajo de 13 px.
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    colors: {
      transparent: "transparent",
      current: "currentColor",
      bg: "var(--bg)",
      surface: { DEFAULT: "var(--surface)", 2: "var(--surface-2)" },
      line: "var(--line)",
      control: "var(--control)",
      fg: "var(--text)",
      muted: "var(--muted)",
      accent: {
        DEFAULT: "var(--accent)",
        hover: "var(--accent-hover)",
        on: "var(--on-accent)",
        text: "var(--accent-text)",
        soft: "var(--accent-soft)",
      },
      ok: { DEFAULT: "var(--ok)", soft: "var(--ok-soft)" },
      warn: { DEFAULT: "var(--warn)", soft: "var(--warn-soft)" },
      bad: { DEFAULT: "var(--bad)", soft: "var(--bad-soft)" },
      overlay: "var(--overlay)",
    },
    fontSize: {
      xs: ["0.8125rem", "1.125rem"], // 13 px: el mínimo de la app
      sm: ["0.875rem", "1.25rem"],
      base: ["0.9375rem", "1.5rem"],
      lg: ["1.0625rem", "1.5rem"],
      xl: ["1.25rem", "1.75rem"],
      "2xl": ["1.625rem", "2rem"],
      "3xl": ["2.125rem", "2.5rem"],
    },
    fontFamily: {
      sans: ['"Instrument Sans Variable"', "system-ui", "Segoe UI", "sans-serif"],
      mono: ['"Geist Mono Variable"', "ui-monospace", "Consolas", "monospace"],
    },
    extend: {
      animation: {
        "fade-in": "fade-in 120ms ease-out",
        "rise-in": "rise-in 160ms ease-out",
        slide: "slide 1.4s ease-in-out infinite",
      },
      maxWidth: { page: "72rem", prose: "65ch" },
    },
  },
  plugins: [],
};

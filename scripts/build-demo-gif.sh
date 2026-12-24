#!/usr/bin/env bash
# Convierte en GIF la toma de scripts/record-demo.mjs, que ya sale montada: solo contiene lo que
# se grabó entre roll() y cut(), a velocidad real. El porqué de cada parámetro está en
# docs/DEMO-GUION.md.
#
# Uso: scripts/build-demo-gif.sh <toma.mp4> <salida.gif> [fps] [colores] [ancho]
set -euo pipefail

V="${1:?falta la toma .mp4}"; OUT="${2:?falta el gif de salida}"
FPS="${3:-10}"; COLORS="${4:-128}"; WIDTH="${5:-800}"

# La paleta sale de los propios fotogramas. Sin tramado: la interfaz son colores planos, y el
# tramado solo añade ruido y peso.
filter="fps=${FPS},scale=${WIDTH}:-1:flags=lanczos,split[a][b];"
filter+="[a]palettegen=max_colors=${COLORS}:stats_mode=full[p];"
filter+="[b][p]paletteuse=dither=none:diff_mode=rectangle"

ffmpeg -y -loglevel error -i "$V" -filter_complex "$filter" "$OUT"
ls -la "$OUT"
ffprobe -v error -show_entries stream=width,height,nb_frames:format=duration -of csv=p=0 "$OUT"

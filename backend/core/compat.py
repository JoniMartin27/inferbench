"""Cálculos de compatibilidad de modelos con hardware.

Implementa las fórmulas del PROJECT_BRIEF:
- size_GB(model, quant) = size_base_gb (FP16) * QUANT_FACTOR[quant] / 2.0
  (QUANT_FACTOR está normalizado a FP16=2.0, así que /2.0 da el ratio relativo real)
- kv_per_token_MB(model, kv): EXACTO desde la arquitectura cuando hay metadata
  (n_layer · n_head_kv · head_dim), si no, heurístico 0.5·(params/7)^0.7. Ambos × KV_FACTOR[kv].
- check_compat() devuelve "api" | "ok" | "moe" | "partial" | "cpu" | "disk" | "fail" | "nofile"
- compute_max_context() devuelve int (tokens)

La KV-cache exacta usa n_layer/n_head_kv/head_dim leídos de la metadata GGUF
(catálogo enriquecido vía scripts/enrich_arch.py; locales vía gguf_reader). Esto
captura GQA/MQA, que la heurística antigua ignoraba (sobrestimaba la KV hasta 8×).
"""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel

from .hardware import NVIDIA_ONLY_ENGINES, SINGLE_GPU_ENGINES, HardwareInfo
from .models_catalog import Model

# VRAM que gasta el motor aparte de pesos y KV (contexto, buffers de cómputo).
OVERHEAD_GB = 0.6

CompatStatus = Literal["api", "ok", "moe", "partial", "cpu", "disk", "fail", "nofile"]


# Factor relativo a FP16 (size base). Q4_K_M tomado como referencia 0.55.
# Bits/param aproximados → factor = bits/16 (relativo a FP16=16 bits)
QUANT_FACTOR: dict[str, float] = {
    "F16": 2.0,
    "fp16": 2.0,
    "BF16": 2.0,
    "Q8_0": 1.0,
    "q8_0": 1.0,  # 8.0 bits
    "Q6_K": 0.81,
    "q6_K": 0.81,  # 6.5
    "Q5_K_M": 0.67,
    "q5_K_M": 0.67,  # 5.4
    "Q5_K_S": 0.65,
    "q5_K_S": 0.65,
    "Q4_K_M": 0.55,
    "q4_K_M": 0.55,  # 4.4
    "Q4_K_S": 0.53,
    "q4_K_S": 0.53,
    "IQ4_XS": 0.50,
    "iq4_xs": 0.50,  # 4.0
    "IQ4_NL": 0.52,
    "iq4_nl": 0.52,
    "Q3_K_L": 0.46,
    "q3_K_L": 0.46,
    "Q3_K_M": 0.42,
    "q3_K_M": 0.42,  # 3.4
    "Q3_K_S": 0.40,
    "q3_K_S": 0.40,
    "IQ3_M": 0.40,
    "iq3_m": 0.40,  # 3.2
    "IQ3_S": 0.38,
    "iq3_s": 0.38,
    "IQ3_XXS": 0.35,
    "iq3_xxs": 0.35,  # 2.8
    "Q2_K": 0.32,
    "q2_K": 0.32,  # 2.6
    "IQ2_M": 0.30,
    "iq2_m": 0.30,  # 2.4
    "IQ2_S": 0.28,
    "iq2_s": 0.28,
    "IQ2_XS": 0.26,
    "iq2_xs": 0.26,  # 2.1
    "IQ2_XXS": 0.24,
    "iq2_xxs": 0.24,  # 1.9
    "IQ1_M": 0.22,
    "iq1_m": 0.22,  # 1.75
    "IQ1_S": 0.19,
    "iq1_s": 0.19,  # 1.5 — extremo
    # vLLM/SGLang/TGI estilos
    "awq": 0.55,
    "gptq": 0.55,
    "fp8": 1.0,
    "bitsandbytes": 0.55,
    "eetq": 0.55,
    "none": 2.0,
}


def quant_factor(quant: str) -> float | None:
    """Factor de una versión, también de las que no están en la tabla (Q4_K_XL, Q2_K_L…)."""
    if f := QUANT_FACTOR.get(quant) or QUANT_FACTOR.get(quant.upper()):
        return f
    if m := re.match(r"(?i)(I|T)?Q(\d)", quant):
        # Las «I» gastan los bits que dicen; las demás, algo más.
        return (int(m[2]) + (0 if m[1] else 0.4)) / 8
    return {"F32": 4.0, "MXFP4": 0.53}.get(quant.upper())


def closest_quant(quants: list[str], wanted: str) -> str:
    """La versión publicada que menos se aleja de `wanted`; a igualdad, la de más calidad."""
    if wanted in quants:
        return wanted
    objetivo = quant_factor(wanted) or QUANT_FACTOR["Q4_K_M"]
    return min(
        quants,
        key=lambda q: (abs((quant_factor(q) or 0) - objetivo), -(quant_factor(q) or 0)),
    )


def bits_per_weight(quant: str) -> float | None:
    """Bits por peso de una cuantización, o None si no está en la tabla.

    Es el número que de verdad dice cuánto se está comprimiendo: `IQ1_S` son 1,5
    bits/peso y `Q4_K_M` son 4,4. La UI lo enseña porque «IQ1_S» no le dice nada a
    nadie, mientras que «1,5 bits/peso» sí.
    """
    b = quant_factor(quant)
    return round(b * 8, 1) if b else None


KV_FACTOR: dict[str, float] = {
    # f16 baseline (2 bytes/valor)
    "f16": 1.0,
    "F16": 1.0,
    "fp16": 1.0,
    "auto": 1.0,
    "bf16": 1.0,
    "BF16": 1.0,
    # 1 byte/valor → 50% del tamaño
    "q8_0": 0.5,
    "Q8_0": 0.5,
    "fp8": 0.5,
    "fp8_e5m2": 0.5,
    "fp8_e4m3": 0.5,
    # 5 bits/valor (~62% en práctica con bloques)
    "q5_0": 0.34,
    "Q5_0": 0.34,
    "q5_1": 0.36,
    "Q5_1": 0.36,
    # 4 bits/valor (~25-28%)
    "q4_0": 0.25,
    "Q4_0": 0.25,
    "q4_1": 0.28,
    "Q4_1": 0.28,
    "iq4_nl": 0.27,
    "IQ4_NL": 0.27,
    # f32 (control/baseline doble)
    "f32": 2.0,
    "F32": 2.0,
}


# Niveles de compresión de KV-cache: K y V se cuantizan iguales por simplicidad
# `label`/`desc` viajan en la respuesta de `/api/optimize/compression` pero la UI NO los
# pinta: traduce por el id del preset (`benchmark.compression.<id>.label`/`.desc`) y solo
# cae a estos textos si algún día llega un preset que no conoce. Van en INGLÉS por eso
# mismo — son el fallback y la documentación de la API, no una cadena de UI.
COMPRESSION_PRESETS: dict[str, dict] = {
    "quality": {
        "label": "Quality",
        "kv_k": "f16",
        "kv_v": "f16",
        "desc": "No KV compression. Maximum precision, highest VRAM use on long contexts.",
    },
    "balanced": {
        "label": "Balanced",
        "kv_k": "q8_0",
        "kv_v": "q8_0",
        "desc": "KV q8_0: 50% less memory with minimal quality loss. Recommended default.",
    },
    "compressed": {
        "label": "Compressed",
        "kv_k": "q8_0",
        "kv_v": "iq4_nl",
        "desc": "K in q8_0 + V in iq4_nl (modern i-quant): ~60% less. Good quality for long contexts.",
    },
    "aggressive": {
        "label": "Aggressive",
        "kv_k": "q4_0",
        "kv_v": "q4_0",
        "desc": "KV q4_0: 75% less memory. Allows huge contexts but costs quality.",
    },
    "extreme": {
        "label": "Extreme (KV in RAM)",
        "kv_k": "q4_0",
        "kv_v": "q4_0",
        "nkvo": True,
        "desc": "q4_0 + KV entirely in RAM (--no-kv-offload). Frees the most VRAM, slow per-token.",
    },
}


def preset_kv_factor(preset_id: str) -> float:
    """Factor KV efectivo de un preset de compresión (promedio de K y V vs f16)."""
    p = COMPRESSION_PRESETS.get(preset_id)
    if not p:
        return 1.0
    k = KV_FACTOR.get(p["kv_k"], 1.0)
    v = KV_FACTOR.get(p["kv_v"], 1.0)
    return (k + v) / 2.0


# Cuantizaciones de mayor a menor calidad (orden estándar)
QUANT_QUALITY_ORDER = ["Q8_0", "Q6_K", "Q5_K_M", "Q4_K_M", "Q3_K_M", "Q2_K"]

# Lista extendida incluyendo i-quants extremos para modelos enormes (>=70B)
QUANT_EXTREME_ORDER = [
    "Q8_0",
    "Q6_K",
    "Q5_K_M",
    "Q4_K_M",
    "IQ4_XS",
    "Q3_K_M",
    "IQ3_M",
    "Q2_K",
    "IQ2_M",
    "IQ2_XS",
    "IQ2_XXS",
    "IQ1_M",
    "IQ1_S",
]


class HardwareSnapshot(BaseModel):
    """Subconjunto de HardwareInfo necesario para los cálculos."""

    vram_gb: float
    ram_gb: float
    # Memoria unificada (Apple Silicon): la VRAM es un trozo de la RAM, no memoria aparte.
    unified: bool = False

    @classmethod
    def from_hardware(
        cls, hw: HardwareInfo, engine: str | None = None, *, reserve_display: bool = True
    ) -> HardwareSnapshot:
        """Forma recomendada de crearlo: conserva si la memoria es unificada.

        Cuenta con lo utilizable de todas las gráficas, o de una si `engine` no reparte el modelo.
        `reserve_display=False` (la memoria entera) es solo para planificar un arranque, que ya se
        acota a la VRAM libre medida.
        """
        if engine in NVIDIA_ONLY_ENGINES and hw.gpus and hw.gpus[0].vendor in ("amd", "intel"):
            vram = 0.0
        elif engine in SINGLE_GPU_ENGINES:
            vram = hw.usable_primary_gb if reserve_display else hw.primary_vram_gb
        else:
            vram = hw.usable_vram_gb if reserve_display else hw.total_vram_gb
        return cls(vram_gb=vram, ram_gb=hw.ram_gb, unified=hw.unified_memory)

    def capacity_gb(self, ram_fraction: float) -> float:
        """VRAM + la fracción de RAM utilizable, sin contar dos veces la memoria unificada."""
        ram = self.ram_gb * ram_fraction
        return max(self.vram_gb, ram) if self.unified else self.vram_gb + ram


class EngineOpts(BaseModel):
    """Opciones de motor relevantes para el cálculo."""

    quant: str = "Q4_K_M"
    kv_cache: str = "f16"
    context_len: int = 4096
    moe_offload: int | bool | None = None  # número de capas en CPU (llama.cpp) o True


def get_model_size_gb(model: Model, quant: str) -> float:
    if model.hf_gguf and (real := model.hf_gguf.sizes.get(quant)):
        return real
    factor = quant_factor(quant)
    if factor is None:
        # fallback Q4_K_M
        factor = QUANT_FACTOR["Q4_K_M"]
    return model.size_base_gb * factor / 2.0  # FP16=2 → ratio relativo a FP16


def _exact_kv_per_token_mb_f16(model: Model) -> float | None:
    """KV por token a f16 calculada de la arquitectura real, o None si faltan dims.

    La KV-cache guarda, por capa y por token, los vectores K y V; con GQA/MQA su
    tamaño lo fija n_head_kv (cabezas de KV), no n_head (cabezas de query):

        bytes/token (f16) = 2 (K+V) · n_layer · n_head_kv · head_dim · 2 (bytes f16)

    Duck-typed con getattr → sirve para Model del catálogo y para cualquier objeto
    con n_layer/n_head_kv/head_dim (p.ej. un GGUF local).
    """
    # Híbridos, ventana deslizante…: no todas las capas guardan KV. Ya viene sumada.
    kv_bytes = getattr(model, "kv_bytes", None)
    if kv_bytes:
        return kv_bytes / (1024 * 1024)
    n_layer = getattr(model, "n_layer", None)
    n_head_kv = getattr(model, "n_head_kv", None)
    head_dim = getattr(model, "head_dim", None)
    if not (n_layer and n_head_kv and head_dim):
        return None
    kv_bytes = 4 * n_layer * n_head_kv * head_dim  # 2·(K+V) · 2 bytes f16
    return kv_bytes / (1024 * 1024)


def kv_per_token_mb_f16(model: Model) -> float:
    """KV por token a f16 (sin compresión): exacta si hay metadata, si no heurística.

    Fuente única de verdad del tamaño base de KV; los factores de compresión se
    aplican multiplicando por KV_FACTOR (o el factor promedio de un preset).
    """
    exact = _exact_kv_per_token_mb_f16(model)
    if exact is not None:
        return exact
    return 0.5 * ((model.params_b / 7.0) ** 0.7)


def with_full_window(model: Model) -> Model:
    """El modelo tal como se planifica con --swa-full.

    `kv_bytes` cuenta la ventana deslizante recortada, y esa opción la guarda entera: vale la
    fórmula de todas las capas. Salvo si da menos, como en los que repasan capas varias veces.
    """
    entero = model.model_copy(update={"kv_bytes": None})
    return max(model, entero, key=kv_per_token_mb_f16)


def get_kv_per_token_mb(model: Model, kv_type: str) -> float:
    return kv_per_token_mb_f16(model) * KV_FACTOR.get(kv_type, 1.0)


def get_kv_per_token_gb(model: Model, kv_type: str) -> float:
    return get_kv_per_token_mb(model, kv_type) / 1024.0


def _active_ratio(model: Model) -> float:
    """active_b/params_b con guardia: params_b=0 no debería darse en el catálogo para
    un MoE, pero así un modelo mal formado degrada a ratio 1.0 en vez de un 500."""
    if model.params_b <= 0:
        return 1.0
    return model.active_b / model.params_b


# VRAM que se reserva además de los pesos de un MoE repartido.
MOE_MARGEN_GB = 1.2


def moe_shared_gb(model: Model, model_size_gb: float) -> float:
    """VRAM que debe caber para un MoE con offload: shared+gating+atención.

    Estimación: ratio_active · model_size (0.4 porque dentro de active_b ~40% son
    params shared, el resto son experts activos) + margen fijo de 1.2 GB.
    """
    return _active_ratio(model) * model_size_gb * 0.4 + MOE_MARGEN_GB


def moe_weights_vram_gb(
    model: Model,
    model_size_gb: float,
    moe_offload: int | bool | None = None,
    ngl: int | None = None,
) -> float:
    """VRAM que ocupan los pesos en GPU de un MoE con --n-cpu-moe activo (sin el
    factor 0.4 de `moe_shared_gb`: aquí se usa para dimensionar ngl/contexto, no
    el check de compatibilidad). + margen fijo de 1.2 GB.

    `moe_offload` = capas cuyos expertos van a CPU; `None` o `True` = todas. llama.cpp
    descarga los expertos de las PRIMERAS capas y sube a GPU las ÚLTIMAS `ngl`, así que
    los expertos que se quedan en GPU son los de las capas que cumplen ambas cosas.
    """
    n_layer = model.n_layer or 32
    en_gpu = n_layer if ngl is None else max(0, min(ngl, n_layer))
    if moe_offload is None or moe_offload is True:
        expertos_gpu = 0
    else:
        expertos_gpu = min(en_gpu, max(0, n_layer - int(moe_offload)))
    activo = _active_ratio(model)
    por_capa = model_size_gb / n_layer
    return por_capa * (activo * en_gpu + (1.0 - activo) * expertos_gpu) + MOE_MARGEN_GB


def check_compat(
    model: Model,
    hw: HardwareSnapshot,
    opts: EngineOpts,
    *,
    engine_id: str,
    is_api: bool,
) -> CompatStatus:
    if is_api:
        return "api"

    model_size = get_model_size_gb(model, opts.quant)
    kv_per_tok = get_kv_per_token_gb(model, opts.kv_cache)
    kv_overhead = opts.context_len * kv_per_tok
    total = model_size + kv_overhead + OVERHEAD_GB

    # Caso especial MoE con --n-cpu-moe
    if model.is_moe and opts.moe_offload and engine_id == "llamacpp" and hw.vram_gb > 0:
        # Para MoE, lo que sí debe caber en VRAM es la "shared+gating" + atención + KV.
        shared = moe_shared_gb(model, model_size)
        if shared + kv_overhead <= hw.vram_gb:
            if total <= hw.capacity_gb(0.8):
                return "moe"
            # Fits in VRAM (working set) pero modelo necesita disco
            return "disk"

    if total <= hw.vram_gb:
        return "ok"
    if hw.vram_gb > 0 and total <= hw.capacity_gb(0.8):
        return "partial"
    if total <= hw.ram_gb * 0.8:
        return "cpu"
    # Disco fallback: si la "working set" cabe (tipo MoE shared+kv) o el modelo
    # < 3× capacidad combinada, mmap puede pagear desde disco con tps muy bajo.
    combined = hw.capacity_gb(1.0)
    if model.is_moe and engine_id == "llamacpp":
        # Para MoE incluso sin moe_offload explícito, mmap permite usar disco
        shared = moe_shared_gb(model, model_size)
        if shared + kv_overhead <= hw.vram_gb and model_size < combined * 3:
            return "disk"
    if model_size < combined * 1.5 and total < combined * 2:
        return "disk"
    return "fail"


def compute_max_context(
    model: Model,
    hw: HardwareSnapshot,
    opts: EngineOpts,
    *,
    engine_id: str,
    is_api: bool,
) -> int:
    if is_api:
        return model.max_ctx

    model_size = get_model_size_gb(model, opts.quant)
    kv_per_tok = get_kv_per_token_gb(model, opts.kv_cache)

    if model.is_moe and opts.moe_offload and engine_id == "llamacpp":
        # Los expertos que NO se descargan siguen ocupando VRAM: contarlos.
        pesos = moe_weights_vram_gb(model, model_size, opts.moe_offload)
        avail = hw.vram_gb - pesos - OVERHEAD_GB
    elif model_size <= hw.vram_gb:
        # Mismo margen que el reparto de capas: con uno menor, el contexto «máximo» no
        # cabía entero y el plan salía «ok» pero con capas fuera de la GPU.
        avail = hw.vram_gb - model_size - OVERHEAD_GB
    else:
        avail = hw.capacity_gb(0.7) - model_size - 0.8

    if avail <= 0.3:
        # Acotar a max_ctx: modelos pequeños (embeddings, 512–2048) fallarían al
        # arrancar con -c 2048 si su ventana es menor.
        return min(2048, model.max_ctx)
    max_tok = int(avail / kv_per_tok) if kv_per_tok > 0 else model.max_ctx
    rounded = (max_tok // 1024) * 1024
    return max(2048, min(rounded, model.max_ctx))

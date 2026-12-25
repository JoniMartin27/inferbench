"""Lector mínimo de metadata GGUF.

Spec: https://github.com/ggml-org/ggml/blob/master/docs/gguf.md
Sólo extrae los KV de la cabecera; ignora tensores. Suficiente para detectar
arquitectura, nombre, n_layer, n_kv_heads, head_dim, contexto, etc.
"""

from __future__ import annotations

import math
import re
import struct
from pathlib import Path
from typing import Any

GGUF_MAGIC = 0x46554747  # "GGUF" little-endian


class GGUFType:
    UINT8 = 0
    INT8 = 1
    UINT16 = 2
    INT16 = 3
    UINT32 = 4
    INT32 = 5
    FLOAT32 = 6
    BOOL = 7
    STRING = 8
    ARRAY = 9
    UINT64 = 10
    INT64 = 11
    FLOAT64 = 12


# Octetos de cada tipo de tamaño fijo. BOOL incluido: `sliding_window_pattern` dice con ellos qué
# capas usan ventana deslizante.
_TAMANOS = {
    GGUFType.UINT8: 1,
    GGUFType.INT8: 1,
    GGUFType.UINT16: 2,
    GGUFType.INT16: 2,
    GGUFType.UINT32: 4,
    GGUFType.INT32: 4,
    GGUFType.FLOAT32: 4,
    GGUFType.BOOL: 1,
    GGUFType.UINT64: 8,
    GGUFType.INT64: 8,
    GGUFType.FLOAT64: 8,
}

# Ningún modelo se acerca a tantas capas; un array más largo no es un dato por capa.
MAX_ARRAY_POR_CAPA = 1024
# Las que admite ggml. Sin tope, una cabecera hostil multiplica enteros gigantes sin soltar el GIL.
MAX_DIMS = 4


def _read_string(data: bytes, offset: int) -> tuple[str, int]:
    (length,) = struct.unpack_from("<Q", data, offset)
    offset += 8
    s = data[offset : offset + length].decode("utf-8", errors="replace")
    return s, offset + length


def _read_value(data: bytes, offset: int, value_type: int) -> tuple[Any, int]:
    if value_type == GGUFType.UINT32:
        (v,) = struct.unpack_from("<I", data, offset)
        return v, offset + 4
    if value_type == GGUFType.INT32:
        (v,) = struct.unpack_from("<i", data, offset)
        return v, offset + 4
    if value_type == GGUFType.FLOAT32:
        (v,) = struct.unpack_from("<f", data, offset)
        return v, offset + 4
    if value_type == GGUFType.BOOL:
        (v,) = struct.unpack_from("<?", data, offset)
        return v, offset + 1
    if value_type == GGUFType.STRING:
        return _read_string(data, offset)
    if value_type == GGUFType.UINT64:
        (v,) = struct.unpack_from("<Q", data, offset)
        return v, offset + 8
    if value_type == GGUFType.INT64:
        (v,) = struct.unpack_from("<q", data, offset)
        return v, offset + 8
    if value_type == GGUFType.FLOAT64:
        (v,) = struct.unpack_from("<d", data, offset)
        return v, offset + 8
    if value_type == GGUFType.UINT8:
        (v,) = struct.unpack_from("<B", data, offset)
        return v, offset + 1
    if value_type == GGUFType.INT8:
        (v,) = struct.unpack_from("<b", data, offset)
        return v, offset + 1
    if value_type == GGUFType.UINT16:
        (v,) = struct.unpack_from("<H", data, offset)
        return v, offset + 2
    if value_type == GGUFType.INT16:
        (v,) = struct.unpack_from("<h", data, offset)
        return v, offset + 2
    if value_type == GGUFType.ARRAY:
        (arr_type,) = struct.unpack_from("<I", data, offset)
        offset += 4
        (arr_len,) = struct.unpack_from("<Q", data, offset)
        offset += 8
        # Los numéricos cortos se conservan: son datos por capa (`head_count_kv` en gemma3n
        # y en los híbridos). Del resto (vocabulario, merges) solo interesa el conteo.
        if arr_type == GGUFType.ARRAY:
            raise ValueError("Nested GGUF arrays are not supported")  # ggml tampoco los admite
        if tamano := _TAMANOS.get(arr_type):
            if offset + arr_len * tamano > len(data):
                raise ValueError("Truncated GGUF array")
            if arr_len > MAX_ARRAY_POR_CAPA:
                return f"<array[{arr_len}]>", offset + arr_len * tamano
        valores: list[Any] = []
        for _ in range(arr_len):
            valor, offset = _read_value(data, offset, arr_type)
            if tamano:
                valores.append(valor)
        return (valores if tamano else f"<array[{arr_len}]>"), offset
    raise ValueError(f"Tipo GGUF desconocido: {value_type}")


def read_gguf_metadata(path: Path, max_header_bytes: int = 16 * 1024 * 1024) -> dict[str, Any]:
    """Lee la metadata KV de un fichero GGUF y devuelve un dict {key: value}.

    Lee `max_header_bytes` desde el principio (16MB cubre incluso vocabularios
    grandes). Lanza ValueError si no es GGUF o el header está corrupto.
    """
    with open(path, "rb") as f:
        data = f.read(max_header_bytes)

    if len(data) < 24:
        raise ValueError("File is too short to be a GGUF")

    offset = 0
    (magic,) = struct.unpack_from("<I", data, offset)
    offset += 4
    if magic != GGUF_MAGIC:
        raise ValueError(f"No es GGUF (magic=0x{magic:08x})")

    (version,) = struct.unpack_from("<I", data, offset)
    offset += 4
    (tensor_count,) = struct.unpack_from("<Q", data, offset)
    offset += 8
    (kv_count,) = struct.unpack_from("<Q", data, offset)
    offset += 8

    kv: dict[str, Any] = {"_gguf_version": version, "_tensor_count": tensor_count}
    for _ in range(kv_count):
        try:
            key, offset = _read_string(data, offset)
            (value_type,) = struct.unpack_from("<I", data, offset)
            offset += 4
            value, offset = _read_value(data, offset, value_type)
        except (struct.error, IndexError, ValueError):
            break  # header truncado o tipo desconocido — devolver lo que ya tenemos
        kv[key] = value
    return kv


# Arquitecturas que comparten (tie) el embedding de entrada con la capa de salida.
# En ellas el lm_head no añade params; en el resto se cuenta aparte.
_TIE_ARCHS = {"gemma", "gemma2", "gemma3"}


def _array_len(v: Any) -> int | None:
    """El lector guarda los arrays como '<array[N]>'; extrae N (p.ej. tamaño de vocab)."""
    if isinstance(v, str):
        m = re.match(r"<array\[(\d+)\]>", v)
        if m:
            return int(m.group(1))
    return None


def _entero(v: Any) -> int | None:
    """Un campo entero de la cabecera, o None si no lo es.

    Si viene como array por capa se devuelve la media redondeada hacia arriba: multiplicada
    por el número de capas da el total real, sin quedarse corta.
    """
    if isinstance(v, list):
        if not v or not all(type(x) is int for x in v):
            return None
        return math.ceil(sum(v) / len(v))
    return v if type(v) is int else None


def _cabezas_kv(meta: dict[str, Any], arch: str) -> int | None:
    """Cabezas de KV; las de atención si la cabecera no las trae (modelo sin GQA)."""
    crudo = meta.get(f"{arch}.attention.head_count_kv")
    return _entero(crudo or meta.get(f"{arch}.attention.head_count"))


# Una capa de ventana deslizante no guarda más celdas que estas: la ventana por cada uno de
# los 4 slots que abre llama-server, más un ubatch.
_SLOTS = 4
_UBATCH = 512
# Contexto para el que se calcula lo que pesa esa capa «por token». Es el mínimo con el que se
# planifica: con uno mayor la cuenta se pasa, nunca se queda corta.
_CTX_REF = 4096


def _por_capa(v: Any, n: int) -> list[int] | None:
    """Un campo entero de la cabecera como lista de `n` capas, venga como venga."""
    if isinstance(v, list):
        return [int(x) for x in v[:n]] if len(v) >= n else None
    return [v] * n if type(v) is int and n <= MAX_ARRAY_POR_CAPA else None


def kv_bytes_per_token(meta: dict[str, Any]) -> int | None:
    """Bytes de KV-cache (f16) por token de contexto, contando solo las capas que la guardan.

    En los modelos anteriores a 2026 son todas y salía `4·n_layer·n_head_kv·head_dim`. Los
    híbridos la guardan en unas pocas (Qwen 3.5: 1 de cada 4; el resto es estado recurrente de
    tamaño fijo), Gemma 4 comparte la de las últimas capas, y otros repasan las mismas capas
    varias veces con una KV por pasada. MEDIDO en Qwen3.5-0.8B: 384 MiB para 32768 tokens,
    que son 6 capas de 25. None si faltan datos.
    """
    arch = meta.get("general.architecture", "")

    def campo(nombre: str) -> Any:
        return meta.get(f"{arch}.{nombre}")

    bloques = _entero(campo("block_count"))
    cabezas_q = campo("attention.head_count")
    if not bloques or not cabezas_q:
        return None
    # Las capas MTP van al final y solo se usan con decodificación especulativa.
    n = bloques - (_entero(campo("nextn_predict_layers")) or 0)
    kv = campo("attention.head_count_kv")
    cabezas = _por_capa(cabezas_q if kv is None else kv, n)
    if not cabezas:
        return None

    n_embd = _entero(campo("embedding_length"))
    q = max(cabezas_q) if isinstance(cabezas_q, list) else cabezas_q
    por_defecto = n_embd // q if n_embd and q else None
    k_dim = _entero(campo("attention.key_length")) or por_defecto
    v_dim = _entero(campo("attention.value_length")) or k_dim
    if not k_dim or not v_dim:
        return None
    dim = k_dim + v_dim
    dim_swa = (_entero(campo("attention.key_length_swa")) or k_dim) + (
        _entero(campo("attention.value_length_swa")) or v_dim
    )

    recurrentes = campo("attention.recurrent_layers")
    intervalo = _entero(campo("full_attention_interval"))
    con_kv = min(n, n - (_entero(campo("attention.shared_kv_layers")) or 0))
    ventana = _entero(campo("attention.sliding_window"))
    patron = campo("attention.sliding_window_pattern")
    peso_swa = min(1.0, (_SLOTS * ventana + _UBATCH) / _CTX_REF) if ventana else 1.0
    vueltas = _entero(campo("num_loops")) or 1
    bucle = range(_entero(campo("loop.start")) or 0, _entero(campo("loop.end")) or 0)

    total = 0.0
    for i in range(con_kv):
        if isinstance(recurrentes, list) and i < len(recurrentes):
            if recurrentes[i]:
                continue
        elif intervalo and (i + 1) % intervalo:
            continue
        # Solo se descuenta la ventana si la cabecera dice qué capas la usan.
        if isinstance(patron, list):
            es_swa = i < len(patron) and bool(patron[i])
        else:
            es_swa = type(patron) is int and patron > 0 and (i + 1) % patron != 0
        capa = 2 * cabezas[i] * (dim_swa if es_swa else dim)
        capa *= peso_swa if es_swa else 1.0
        total += capa * ((_entero(campo("loop.count")) or 1) if i in bucle else vueltas)
    return math.ceil(total) or None


def _parse_size_label(sl: Any) -> float | None:
    """'1B'→1e9, '1.5B'→1.5e9, '360M'→360e6. Devuelve None para formatos MoE ('8x7B')."""
    if not isinstance(sl, str):
        return None
    m = re.match(r"^\s*([\d.]+)\s*([BM])\s*$", sl, re.IGNORECASE)
    if not m:
        return None
    return float(m.group(1)) * (1e9 if m.group(2).upper() == "B" else 1e6)


def estimate_param_count(meta: dict[str, Any]) -> int | None:
    """Cuenta de parámetros REAL (independiente del quant) a partir de la metadata.

    Prioridad: general.parameter_count → cálculo desde dimensiones de arquitectura
    (con desambiguación tied/untied vía size_label) → general.size_label.
    Mucho más fiable que estimar desde el tamaño de archivo, que varía con el quant.
    """
    arch = meta.get("general.architecture", "")
    pc = meta.get("general.parameter_count")
    if pc:
        try:
            return int(pc)
        except (TypeError, ValueError):
            pass

    size_label_pc = _parse_size_label(meta.get("general.size_label"))

    n_layer = _entero(meta.get(f"{arch}.block_count"))
    n_embd = _entero(meta.get(f"{arch}.embedding_length"))
    n_ff = _entero(meta.get(f"{arch}.feed_forward_length"))
    n_head = _entero(meta.get(f"{arch}.attention.head_count"))
    n_head_kv = _cabezas_kv(meta, arch) or n_head
    head_dim = _entero(meta.get(f"{arch}.attention.key_length")) or (
        (n_embd // n_head) if (n_embd and n_head) else None
    )
    vocab = _entero(meta.get(f"{arch}.vocab_size")) or _array_len(meta.get("tokenizer.ggml.tokens"))
    n_expert = _entero(meta.get(f"{arch}.expert_count")) or 0
    n_ff_exp = _entero(meta.get(f"{arch}.expert_feed_forward_length")) or n_ff

    if not (n_layer and n_embd and n_ff and n_head and head_dim):
        return int(size_label_pc) if size_label_pc else None

    q_dim = n_head * head_dim
    kv_dim = n_head_kv * head_dim
    attn = n_embd * q_dim + 2 * n_embd * kv_dim + q_dim * n_embd  # q, k, v, o
    if n_expert and n_expert > 1:
        ffn = n_expert * (3 * n_embd * n_ff_exp) + n_embd * n_expert  # expertos + router
    else:
        ffn = 3 * n_embd * n_ff  # SwiGLU: gate + up + down
    body = n_layer * (attn + ffn + 2 * n_embd)  # +norms (despreciable)
    emb = (vocab or 0) * n_embd
    tied = body + emb
    untied = body + 2 * emb

    if size_label_pc:
        return int(tied if abs(tied - size_label_pc) <= abs(untied - size_label_pc) else untied)
    if arch in _TIE_ARCHS:
        return int(tied)
    return int(untied)


def read_header(data: bytes) -> tuple[dict[str, Any], dict[str, int]]:
    """(metadatos, número de elementos de cada tensor) de una cabecera entera.

    Lanza (struct.error o ValueError) si `data` no llega a contenerla. Puede venir de cualquiera:
    lo que tarda depende solo de lo que ocupa `data`, nunca de las cantidades que declare.
    """
    if len(data) < 24 or struct.unpack_from("<I", data)[0] != GGUF_MAGIC:
        raise ValueError("Not a GGUF file")
    n_tensores, n_kv = struct.unpack_from("<QQ", data, 8)
    pos = 24
    meta: dict[str, Any] = {}
    for _ in range(n_kv):
        clave, pos = _read_string(data, pos)
        (tipo,) = struct.unpack_from("<I", data, pos)
        meta[clave], pos = _read_value(data, pos + 4, tipo)
    tensores: dict[str, int] = {}
    for _ in range(n_tensores):
        nombre, pos = _read_string(data, pos)
        (n_dims,) = struct.unpack_from("<I", data, pos)
        if n_dims > MAX_DIMS:
            raise ValueError("Invalid GGUF tensor")
        tensores[nombre] = math.prod(struct.unpack_from(f"<{n_dims}Q", data, pos + 4))
        pos += 4 + 8 * n_dims + 4 + 8  # dims, tipo y posición
    if pos > len(data):
        raise ValueError("Truncated GGUF header")
    return meta, tensores


def active_params(meta: dict[str, Any], tensores: dict[str, int]) -> int:
    """Parámetros que intervienen por token: ni los expertos que no se eligen ni las tablas de
    consulta (`per_layer_token_embd`, de las que se lee una fila). Contados tensor a tensor: por
    fórmula fallaba en Nemotron (expertos de dos matrices) y en Qwen 4 (tabla de 20B)."""
    arch = meta["general.architecture"]
    total = sum(tensores.values())
    expertos = _entero(meta.get(f"{arch}.expert_count")) or 0
    if expertos <= 1:
        return total
    usados = meta.get(f"{arch}.expert_used_count")
    usados = max(usados) if isinstance(usados, list) else usados
    de_expertos = sum(n for t, n in tensores.items() if "_exps." in t)
    tablas = sum(n for t, n in tensores.items() if t.startswith("per_layer_token_embd"))
    if not usados or not de_expertos:
        raise ValueError("MoE without expert tensors")
    return round(total - tablas - de_expertos * (1 - usados / expertos))


def summarize(meta: dict[str, Any]) -> dict[str, Any]:
    """Resumen amigable de la metadata GGUF."""
    arch = meta.get("general.architecture", "?")
    name = meta.get("general.name") or meta.get("general.basename") or ""
    quant_v = meta.get("general.file_type") or meta.get("general.quantization_version")
    n_layer = _entero(meta.get(f"{arch}.block_count"))
    n_head = _entero(meta.get(f"{arch}.attention.head_count"))
    n_head_kv = _cabezas_kv(meta, arch)
    n_embd = _entero(meta.get(f"{arch}.embedding_length"))
    ctx = _entero(meta.get(f"{arch}.context_length"))
    # head_dim desde key_length (igual que estimate_param_count): en modelos con head_dim
    # desacoplado de n_embd/n_head, n_embd//n_head da mal la KV-cache exacta.
    head_dim = _entero(meta.get(f"{arch}.attention.key_length")) or (
        (n_embd // n_head) if (n_embd and n_head) else None
    )
    return {
        "architecture": arch,
        "name": name,
        "n_layer": n_layer,
        "n_head": n_head,
        "n_head_kv": n_head_kv,
        "n_embd": n_embd,
        "head_dim": head_dim,
        "kv_bytes": kv_bytes_per_token(meta),
        "context_length": ctx,
        "file_type": quant_v,
    }

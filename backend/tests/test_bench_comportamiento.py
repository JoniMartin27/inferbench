"""Fija el comportamiento que hoy ningún test cubre en core/bench (mutantes supervivientes)."""

from core.bench.prompts import (
    PROMPTS_FILE,
    Check,
    Prompt,
    _build_chat_body,
    _find_local_mmproj,
    _image_b64,
    _prompt_user_text,
    load_prompts,
)
from core.bench.scoring import _check_passes, _q_content, _q_tokens, _quality_heuristic


def _p(**kw) -> Prompt:
    return Prompt(**{"id": "x", "name": "x", "type": "chat", "prompt": "hola", **kw})


def test_number_near_la_ventana_es_inclusiva_y_por_defecto_vale_64():
    relleno = " " + "x" * 62 + " "  # 64 caracteres sin dígitos entre el ancla y el número
    check = Check(kind="number", value="5", near=["ana"])
    assert check.window == 64
    assert _check_passes(check, "ana" + relleno + "5") is True
    assert _check_passes(check, "ana" + relleno + " 5") is False  # 65: fuera de ventana


def test_heuristica_con_referencia_numerica_pesa_050_numeros_035_fbeta():
    # recall 1/5, precisión 1 -> F2 = 5*0.2/(4+0.2) = 1/4.2; sin bigramas comunes; números 1/1.
    nota = _quality_heuristic("42", "El resultado es 42 manzanas rojas grandes")
    assert nota == round(100 * (0.5 * 1.0 + 0.35 * (1 / 4.2)), 1) == 58.3


def test_heuristica_sin_referencia_tiene_tope_70_y_escala_con_la_longitud():
    largo = " ".join(f"w{i}" for i in range(100))
    assert len(largo) >= 300
    assert _quality_heuristic(largo, "") == 70.0
    assert _quality_heuristic("z" * 150, "") == 35.0


def test_penalizacion_por_repeticion_tiene_suelo_030_sin_referencia():
    bucle = ("a b " * 50).strip()  # 100 tokens, 2 bigramas distintos de 99
    assert _quality_heuristic(bucle, "") == round(70.0 * (len(bucle) / 300.0) * 0.3, 1)


def test_penalizacion_por_repeticion_tambien_se_aplica_con_referencia():
    ref = "energía solar limpia"
    assert _quality_heuristic(ref, ref) == 100.0
    assert _quality_heuristic(" ".join([ref] * 10), ref) == 30.0


def test_stem_por_prefijo_de_6_caracteres_y_numeros_intactos():
    assert _q_content(_q_tokens("generan regulación 12345678")) == ["genera", "regula", "12345678"]


def test_context_file_se_antepone_separado_por_linea_en_blanco():
    p = next(p for p in load_prompts() if p.context_file)
    contexto = (PROMPTS_FILE.parent / p.context_file).read_text(encoding="utf-8")
    assert _prompt_user_text(p) == f"{contexto}\n\n{p.prompt}"


def test_context_file_ilegible_cae_al_prompt_tal_cual():
    assert _prompt_user_text(_p(context_file="no-existe-este-fichero.txt")) == "hola"


def test_chat_body_exacto_y_el_sampling_pisa_los_valores_base():
    assert _build_chat_body("m", _p(target_tokens=17), {}) == {
        "model": "m",
        "messages": [{"role": "user", "content": "hola"}],
        "max_tokens": 17,
        "stream": True,
    }
    cuerpo = _build_chat_body("m", _p(target_tokens=17), {"temperature": 0.2, "max_tokens": 5})
    assert cuerpo["max_tokens"] == 5 and cuerpo["temperature"] == 0.2 and cuerpo["stream"] is True


def test_load_prompts_esta_cacheado_y_devuelve_la_misma_lista():
    assert load_prompts() is load_prompts()
    assert load_prompts.cache_info().maxsize == 1


def test_mmproj_se_detecta_sin_distinguir_mayusculas(tmp_path):
    (tmp_path / "modelo-Q4.gguf").write_bytes(b"x")
    assert _find_local_mmproj(tmp_path) is None
    proyector = tmp_path / "Modelo-MMPROJ-f16.gguf"
    proyector.write_bytes(b"x")
    assert _find_local_mmproj(tmp_path) == proyector


def test_imagen_con_ruta_absoluta_y_extension_desconocida(tmp_path):
    foto = tmp_path / "foto.extrara"
    foto.write_bytes(b"\x00\x01\x02")
    assert _image_b64(str(foto)) == ("image/png", "AAEC")

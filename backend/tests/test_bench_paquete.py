"""El corte de core/benchmark.py en core/bench/ es transparente: mismos objetos, misma ruta."""

import tomllib
from pathlib import Path

import pytest

import core.bench.prompts as prompts_mod
import core.bench.scoring as scoring_mod
import core.benchmark as benchmark

NOMBRES_PROMPTS = [
    "Check",
    "Prompt",
    "PROMPTS_FILE",
    "_prompt_user_text",
    "_image_b64",
    "_image_data_url",
    "_find_local_mmproj",
    "_build_chat_body",
    "load_prompts",
    "get_prompt",
]
NOMBRES_SCORING = [
    "_QUALITY_STOP",
    "_q_tokens",
    "_q_content",
    "_q_numbers",
    "_q_repetition_penalty",
    "_q_fbeta",
    "_q_norm",
    "_quality_keywords",
    "_num_spans",
    "_check_passes",
    "_quality_checks",
    "_failed_checks",
    "_quality_heuristic",
]


@pytest.mark.parametrize("nombre", NOMBRES_PROMPTS)
def test_prompts_mismo_objeto(nombre):
    assert getattr(benchmark, nombre) is getattr(prompts_mod, nombre), nombre


@pytest.mark.parametrize("nombre", NOMBRES_SCORING)
def test_scoring_mismo_objeto(nombre):
    assert getattr(benchmark, nombre) is getattr(scoring_mod, nombre), nombre


def test_prompts_file_existe_y_carga():
    assert prompts_mod.PROMPTS_FILE.is_file(), f"no existe {prompts_mod.PROMPTS_FILE}"
    assert prompts_mod.PROMPTS_FILE.parent.name == "data"
    assert len(prompts_mod.load_prompts()) > 0, "load_prompts() no devolvió prompts"


def test_core_bench_en_packages_de_pyproject():
    pyproject = Path(__file__).resolve().parent.parent / "pyproject.toml"
    packages = tomllib.loads(pyproject.read_text(encoding="utf-8"))["tool"]["setuptools"][
        "packages"
    ]
    assert "core.bench" in packages, f"core.bench falta en packages: {packages}"

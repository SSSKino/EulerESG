"""Provider selection and embedding artifact identities."""

from __future__ import annotations

import os

DEFAULT_EMBEDDING_MODEL_NAME = "microsoft/harrier-oss-v1-0.6b"
DEFAULT_RERANK_MODEL_NAME = "microsoft/harrier-oss-v1-0.6b"
DEFAULT_QIANWEN_EMBEDDING_MODEL = "qwen3.7-text-embedding"
QIANWEN_RERANK_MODEL = "qwen3.7-text-rerank"
_QIANWEN_EMBEDDING_DIMENSIONS = {
    DEFAULT_QIANWEN_EMBEDDING_MODEL: {256, 512, 768, 1024, 1536, 2048, 2560},
    "text-embedding-v3": {512, 768, 1024},
    "text-embedding-v4": {64, 128, 256, 512, 768, 1024, 1536, 2048},
}

DEFAULT_EMBEDDING_QUERY_PROMPT = (
    "Instruct: Retrieve the most relevant evidence passages from the ESG report for the given SASB/ESG disclosure metric, "
    "including directly matching values, units, time periods, scope, methodology, and surrounding evidence.\n"
    "Query: "
)

_MODEL_DTYPE_ALIASES = {
    "float32": "float32",
    "fp32": "float32",
    "full": "float32",
    "float": "float32",
    "bfloat16": "bfloat16",
    "bf16": "bfloat16",
    "float16": "float16",
    "fp16": "float16",
    "half": "float16",
    "auto": "auto",
}


def normalize_model_dtype(value: str | None, default: str = "float32") -> str:
    raw = str(value or "").strip().lower()
    if not raw:
        raw = str(default or "float32").strip().lower()
    return _MODEL_DTYPE_ALIASES.get(raw, _MODEL_DTYPE_ALIASES.get(str(default).strip().lower(), "float32"))


def _configured_provider(key: str) -> str:
    provider = os.getenv(key, "local").strip().lower() or "local"
    if provider not in {"local", "qianwen"}:
        raise ValueError(f"{key} must be local or qianwen.")
    return provider


def get_embedding_provider() -> str:
    return _configured_provider("EMBEDDING_PROVIDER")


def get_rerank_provider() -> str:
    return _configured_provider("RERANK_PROVIDER")


def get_configured_embedding_model_name(default: str = DEFAULT_EMBEDDING_MODEL_NAME) -> str:
    if get_embedding_provider() == "qianwen":
        return os.getenv("QIANWEN_EMBEDDING_MODEL", "").strip() or DEFAULT_QIANWEN_EMBEDDING_MODEL
    return str(os.getenv("EMBEDDING_MODEL", "") or default).strip() or default


def get_configured_rerank_model_name(default: str = DEFAULT_RERANK_MODEL_NAME) -> str:
    if get_rerank_provider() == "qianwen":
        return QIANWEN_RERANK_MODEL
    return str(os.getenv("RERANK_MODEL", "") or default).strip() or default


def get_qianwen_embedding_dimensions(model_name: str) -> int:
    default_dimensions = "2560" if model_name == DEFAULT_QIANWEN_EMBEDDING_MODEL else "1024"
    try:
        dimensions = int(os.getenv("QIANWEN_EMBEDDING_DIMENSIONS", default_dimensions))
    except ValueError:
        raise ValueError("QIANWEN_EMBEDDING_DIMENSIONS must be an integer.") from None
    supported = _QIANWEN_EMBEDDING_DIMENSIONS.get(model_name)
    if supported is None:
        supported_models = ", ".join(_QIANWEN_EMBEDDING_DIMENSIONS)
        raise ValueError(f"QIANWEN_EMBEDDING_MODEL must be one of: {supported_models}.")
    if dimensions not in supported:
        raise ValueError(f"QIANWEN_EMBEDDING_DIMENSIONS is not supported by {model_name}.")
    return dimensions


def get_embedding_artifact_identity(model_name: str | None = None) -> str:
    model_name = model_name or get_configured_embedding_model_name()
    if get_embedding_provider() == "qianwen":
        return f"qianwen:{model_name}:{get_qianwen_embedding_dimensions(model_name)}"
    return model_name


def embedding_artifact_matches(stored_identity: str | None, model_name: str | None = None) -> bool:
    expected = get_embedding_artifact_identity(model_name)
    if stored_identity:
        return stored_identity == expected
    # Older report artifacts had no model metadata and predate the API provider.
    return get_embedding_provider() == "local"


def get_configured_embedding_model_dtype(default: str = "float32") -> str:
    return normalize_model_dtype(os.getenv("EMBEDDING_MODEL_DTYPE"), default)


def get_configured_rerank_model_dtype(default: str = "float32") -> str:
    return normalize_model_dtype(os.getenv("RERANK_MODEL_DTYPE"), default)


def get_embedding_query_prompt() -> str:
    return str(os.getenv("EMBEDDING_QUERY_PROMPT", "") or DEFAULT_EMBEDDING_QUERY_PROMPT)


def should_instruction_prompt_queries(model_name_or_path: str | None = None) -> bool:
    flag = str(os.getenv("EMBEDDING_QUERY_PROMPT_ENABLED", "1") or "1").strip().lower()
    if flag in ("0", "false", "no", "off"):
        return False
    model = str(model_name_or_path or get_configured_embedding_model_name() or "").lower()
    return "harrier-oss" in model or str(os.getenv("EMBEDDING_FORCE_QUERY_PROMPT", "") or "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )

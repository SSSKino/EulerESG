"""Text embedding and reranking adapters for the Qianwen AI Platform."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from functools import lru_cache
import os
import re

import httpx
import numpy as np

from .embedding_settings import QIANWEN_RERANK_MODEL, get_qianwen_embedding_dimensions

EMBEDDING_URL = "https://maas.qianwenaiapi.com/compatible-mode/v1/embeddings"
RERANK_URL = "https://maas.qianwenaiapi.com/api/v1/services/rerank/text-rerank/text-rerank"
EMBEDDING_BATCH_LIMIT = 10
RERANK_DOCUMENT_LIMIT = 500


class QianwenModelError(RuntimeError):
    """An API failure safe to log without credentials or request bodies."""


def require_qianwen_api_key() -> str:
    key = os.getenv("QIANWEN_API_KEY", "").strip() or os.getenv("DASHSCOPE_API_KEY", "").strip()
    if not key:
        raise QianwenModelError("Qianwen models require QIANWEN_API_KEY or DASHSCOPE_API_KEY.")
    return key


@lru_cache(maxsize=1)
def _client() -> httpx.Client:
    return httpx.Client(timeout=httpx.Timeout(45, connect=10), follow_redirects=False)


def _post_json(url: str, operation: str, data: dict, api_key: str) -> dict:
    try:
        response = _client().post(url, json=data, headers={"Authorization": f"Bearer {api_key}"})
        response.raise_for_status()
        payload = response.json()
    except httpx.HTTPStatusError as exc:
        raise QianwenModelError(f"Qianwen {operation} failed with HTTP {exc.response.status_code}.") from None
    except httpx.RequestError as exc:
        raise QianwenModelError(f"Qianwen {operation} request failed ({type(exc).__name__}).") from None
    except ValueError:
        raise QianwenModelError(f"Qianwen {operation} returned invalid JSON.") from None
    if not isinstance(payload, dict):
        raise QianwenModelError(f"Qianwen {operation} returned an invalid response object.")
    return payload


def _rows_in_input_order(rows: object, count: int, operation: str) -> list[dict]:
    by_index: dict[int, dict] = {}
    if isinstance(rows, list):
        for row in rows:
            index = row.get("index") if isinstance(row, dict) else None
            if type(index) is not int or not 0 <= index < count or index in by_index:
                break
            by_index[index] = row
        else:
            if len(by_index) == count:
                return [by_index[index] for index in range(count)]
    raise QianwenModelError(f"Qianwen {operation} returned incomplete or invalid result indices.")


def _limit_utf8(text: str, byte_limit: int) -> str:
    return text.encode("utf-8")[:byte_limit].decode("utf-8", errors="ignore")


_MEASUREMENT = re.compile(
    r"(?<![\w.\-])\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b|(?:metric\s+)?tonnes?\b|tons?\b|[kmg]?wh\b|[kmg]?j\b|tco2e?\b|kg\b)",
    re.IGNORECASE,
)
_NUMBER = re.compile(r"(?<![\w.\-])\d[\d,]*(?:\.\d+)?(?![\w.\-])")
_WORDS = re.compile(r"[^\W\d_]{3,}")


def _rerank_passage(text: str, limit: int, metric_words: set[str]) -> str:
    if len(text.encode("utf-8")) <= limit:
        return text

    # Rank complete evidence lines before surrounding prose. Only shorten a
    # data line itself when it cannot fit, keeping both its label and a value.
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    weighted = []
    for index, line in enumerate(lines):
        measured = _MEASUREMENT.search(line)
        number = measured or _NUMBER.search(line)
        if number is None:
            continue
        overlap = len(metric_words.intersection(_WORDS.findall(line.lower())))
        row = line.count("|") >= 2 or "[Row]" in line
        line_size = len(line.encode("utf-8"))
        weighted.append((bool(measured or row), overlap, line_size <= limit, index, number))
    if not weighted:
        return _limit_utf8(text, limit)

    remaining = limit
    selected: dict[int, str] = {}
    for _, _, _, index, number in sorted(weighted, key=lambda item: item[:3], reverse=True):
        line = lines[index]
        size = len(line.encode("utf-8"))
        if size + int(bool(selected)) <= remaining:
            remaining -= size + int(bool(selected))
            selected[index] = line
        elif not selected:
            prefix = _limit_utf8(line[:number.start()], min(160, limit // 4)).rstrip()
            start = max(len(prefix), number.start() - limit // 12)
            separator = " ... " if start > len(prefix) else ""
            suffix = _limit_utf8(line[start:], limit - len((prefix + separator).encode("utf-8")))
            selected[index] = prefix + separator + suffix
            remaining = limit - len(selected[index].encode("utf-8"))

    # Keep adjacent headings/units where they fit, without evicting data rows.
    for index in sorted(selected):
        preceding = index - 1
        if preceding >= 0 and preceding not in selected:
            size = len(lines[preceding].encode("utf-8")) + 1
            if size <= remaining:
                selected[preceding] = lines[preceding]
                remaining -= size
    return "\n".join(selected[index] for index in sorted(selected))


class QianwenEmbedding:
    """Provide the encode interface used by report and query retrieval."""

    def __init__(self, model_name: str):
        self.model_name = model_name
        self.dimensions = get_qianwen_embedding_dimensions(model_name)
        self._api_key = require_qianwen_api_key()

    def encode(
        self,
        texts: Sequence[str],
        *,
        batch_size: int = EMBEDDING_BATCH_LIMIT,
        normalize_embeddings: bool = False,
        convert_to_numpy: bool = True,
        show_progress_bar: bool = False,
        prompt: str | None = None,
    ) -> np.ndarray | list:
        size = min(EMBEDDING_BATCH_LIMIT, max(1, int(batch_size)))
        output = np.zeros((len(texts), self.dimensions), dtype=np.float32)
        eligible = [
            (index, _limit_utf8(f"{prompt or ''}{text}", 8000))
            for index, text in enumerate(texts)
            if text.strip()
        ]
        for start in range(0, len(eligible), size):
            batch = eligible[start:start + size]
            payload = _post_json(
                EMBEDDING_URL,
                "embedding",
                {
                    "model": self.model_name,
                    "input": [text for _, text in batch],
                    "dimensions": self.dimensions,
                    "encoding_format": "float",
                },
                self._api_key,
            )
            rows = _rows_in_input_order(payload.get("data"), len(batch), "embedding")
            try:
                matrix = np.asarray([row.get("embedding") for row in rows], dtype=np.float32)
            except (TypeError, ValueError, OverflowError):
                raise QianwenModelError("Qianwen embedding returned invalid vectors.") from None
            if matrix.shape != (len(batch), self.dimensions) or not np.isfinite(matrix).all():
                raise QianwenModelError("Qianwen embedding returned invalid vector dimensions or values.")
            norms = np.linalg.norm(matrix.astype(np.float64), axis=1, keepdims=True)
            if np.any(norms == 0):
                raise QianwenModelError("Qianwen embedding returned an empty vector.")
            output[[index for index, _ in batch]] = matrix / norms if normalize_embeddings else matrix
        return output if convert_to_numpy else output.tolist()


class QianwenReranker:
    """Return scores in pair order, as expected by the existing reranker pipeline."""

    def __init__(self):
        self._api_key = require_qianwen_api_key()

    def compute_score(
        self,
        sentence_pairs: Sequence[Sequence[str]],
        normalize: bool = False,
        instruction: str | None = None,
    ) -> list[float]:
        scores = [0.0] * len(sentence_pairs)
        groups: dict[str, list[tuple[int, str]]] = defaultdict(list)
        for index, (query, passage) in enumerate(sentence_pairs):
            groups[query].append((index, passage))

        for query, pairs in groups.items():
            if not query.strip() or len(pairs) > RERANK_DOCUMENT_LIMIT:
                raise QianwenModelError("Qianwen reranking requires a query and at most 500 documents.")
            # Scores are request-relative. Fit the entire query's candidate pool
            # in one request using a conservative UTF-8 budget instead of batching.
            budget = min(3900, 116000 // len(pairs))
            query_text = _limit_utf8(query, min(2000, budget // 3))
            instruct = _limit_utf8(instruction or "", min(700, budget // 6))
            doc_budget = budget - len(query_text.encode("utf-8")) - len(instruct.encode("utf-8"))
            metric = next((line[len("Canonical metric:"):] for line in query.splitlines() if line.startswith("Canonical metric:")), query_text)
            metric_words = set(_WORDS.findall(metric.lower()))
            payload = _post_json(
                RERANK_URL,
                "rerank",
                {
                    "model": QIANWEN_RERANK_MODEL,
                    "input": {
                        "query": query_text,
                        "documents": [_rerank_passage(text, doc_budget, metric_words) or "[empty passage]" for _, text in pairs],
                    },
                    "parameters": {
                        "top_n": len(pairs),
                        **({"instruct": instruct} if instruct else {}),
                    },
                },
                self._api_key,
            )
            output = payload.get("output")
            results = _rows_in_input_order(
                output.get("results") if isinstance(output, dict) else None, len(pairs), "rerank"
            )
            for (index, _), row in zip(pairs, results, strict=True):
                score = row.get("relevance_score")
                if type(score) not in {float, int} or not 0 <= score <= 1:
                    raise QianwenModelError("Qianwen rerank returned an invalid relevance score.")
                scores[index] = float(score)
        return scores

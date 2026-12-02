import json
import os
import unittest
from unittest.mock import patch

import httpx
import numpy as np

from esg_encoding.embedding_settings import (
    embedding_artifact_matches,
    get_configured_embedding_model_name,
    get_configured_rerank_model_name,
    get_qianwen_embedding_dimensions,
)
from esg_encoding.qianwen_models import (
    QianwenEmbedding,
    QianwenModelError,
    QianwenReranker,
)


class QianwenModelsTests(unittest.TestCase):
    def setUp(self):
        environment = {
            "EMBEDDING_PROVIDER": "qianwen",
            "RERANK_PROVIDER": "qianwen",
            "QIANWEN_API_KEY": "test-key",
            "QIANWEN_EMBEDDING_MODEL": "",
            "QIANWEN_EMBEDDING_DIMENSIONS": "256",
        }
        patcher = patch.dict(os.environ, environment)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_embedding_batches_preserve_indices_and_normalize(self):
        os.environ.pop("QIANWEN_EMBEDDING_DIMENSIONS")
        sizes = []

        def response(request):
            self.assertEqual(str(request.url), "https://maas.qianwenaiapi.com/compatible-mode/v1/embeddings")
            self.assertEqual(request.headers["authorization"], "Bearer test-key")
            body = json.loads(request.content)
            self.assertEqual(body["model"], "qwen3.7-text-embedding")
            self.assertEqual(body["dimensions"], 2560)
            sizes.append(len(body["input"]))
            rows = []
            for index, text in enumerate(body["input"]):
                vector = [0.0] * 2560
                vector[int(text)] = 2.0
                rows.append({"index": index, "embedding": vector})
            return httpx.Response(200, json={"data": rows[::-1]})

        with httpx.Client(transport=httpx.MockTransport(response)) as client:
            with patch("esg_encoding.qianwen_models._client", return_value=client):
                texts = [str(index) for index in range(23)]
                texts.insert(13, " ")
                matrix = QianwenEmbedding(get_configured_embedding_model_name()).encode(
                    texts, batch_size=32, normalize_embeddings=True
                )

        self.assertEqual(sizes, [10, 10, 3])
        self.assertEqual(matrix.shape, (24, 2560))
        self.assertEqual(matrix.dtype, np.float32)
        self.assertFalse(matrix[13].any())
        np.testing.assert_array_equal(np.delete(matrix, 13, axis=0), np.eye(23, 2560))

    def test_rerank_scores_whole_pool_once_and_restores_order(self):
        requests = []

        def response(request):
            self.assertEqual(
                str(request.url), "https://maas.qianwenaiapi.com/api/v1/services/rerank/text-rerank/text-rerank"
            )
            body = json.loads(request.content)
            requests.append(body)
            self.assertEqual(body["model"], "qwen3.7-text-rerank")
            self.assertEqual(body["model"], get_configured_rerank_model_name())
            self.assertEqual(body["parameters"], {"instruct": "Find disclosure evidence", "top_n": 40})
            documents = body["input"]["documents"]
            payload_bytes = len(body["input"]["query"].encode()) + len(body["parameters"]["instruct"].encode())
            for passage in documents:
                self.assertLessEqual(len(passage.encode()), 4000)
            self.assertLessEqual(40 * payload_bytes + sum(len(doc.encode()) for doc in documents), 120000)
            return httpx.Response(200, json={"output": {"results": [
                {"index": index, "relevance_score": index / 40}
                for index in reversed(range(40))
            ]}})

        with httpx.Client(transport=httpx.MockTransport(response)) as client:
            with patch("esg_encoding.qianwen_models._client", return_value=client):
                scores = QianwenReranker().compute_score(
                    [("emissions " * 900, "emissions " * 1024)] * 40,
                    instruction="Find disclosure evidence",
                )
        self.assertEqual(len(requests), 1)
        self.assertEqual(scores, [index / 40 for index in range(40)])

    def test_provider_errors_are_safe_and_incomplete_payloads_are_rejected(self):
        with httpx.Client(transport=httpx.MockTransport(
            lambda _: httpx.Response(429, json={"error": "private-content"})
        )) as client:
            with patch("esg_encoding.qianwen_models._client", return_value=client):
                with self.assertRaisesRegex(QianwenModelError, r"^Qianwen rerank failed with HTTP 429\.$"):
                    QianwenReranker().compute_score([("query", "private-content")])

        with httpx.Client(transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={"output": {"results": [{"index": 0, "relevance_score": 0.1}]}})
        )) as client:
            with patch("esg_encoding.qianwen_models._client", return_value=client):
                with self.assertRaisesRegex(QianwenModelError, "invalid result indices"):
                    QianwenReranker().compute_score([("query", "a"), ("query", "b")])

    def test_rerank_preserves_values_in_long_passages_and_complete_rows(self):
        passage = "context " * 112 + "Employee engagement: 87%"
        row = "| Employee engagement | % | FY2023: 84% | FY2024: 87% |"
        table = "Executive summary\n" + "context " * 112 + "\n" + row
        pairs = [["Canonical metric: Employee engagement\n" + "definition " * 90, passage]] * 79
        pairs.append([pairs[0][0], table])

        def response(request):
            documents = json.loads(request.content)["input"]["documents"]
            self.assertEqual(len(documents), 80)
            self.assertIn("Employee engagement: 87%", documents[0])
            self.assertIn(row, documents[-1])
            return httpx.Response(200, json={"output": {"results": [
                {"index": i, "relevance_score": 0.5} for i in range(80)
            ]}})

        with httpx.Client(transport=httpx.MockTransport(response)) as client:
            with patch("esg_encoding.qianwen_models._client", return_value=client):
                QianwenReranker().compute_score(pairs, instruction="ranking rules " * 90)

    def test_artifact_compatibility_includes_provider_and_dimension(self):
        self.assertTrue(embedding_artifact_matches("qianwen:qwen3.7-text-embedding:256"))
        self.assertFalse(embedding_artifact_matches("qianwen:text-embedding-v4:256"))
        self.assertFalse(embedding_artifact_matches("qianwen:qwen3.7-text-embedding:1024"))
        self.assertFalse(embedding_artifact_matches("microsoft/harrier-oss-v1-0.6b"))
        self.assertFalse(embedding_artifact_matches(None))
        with patch.dict(os.environ, {"EMBEDDING_PROVIDER": "local"}):
            self.assertTrue(embedding_artifact_matches(None))
            self.assertFalse(embedding_artifact_matches("qianwen:qwen3.7-text-embedding:256"))

    def test_embedding_dimensions_match_the_selected_model(self):
        self.assertEqual(get_qianwen_embedding_dimensions(get_configured_embedding_model_name()), 256)
        with patch.dict(os.environ, {"QIANWEN_EMBEDDING_DIMENSIONS": "64"}):
            with self.assertRaisesRegex(ValueError, "not supported by qwen3.7-text-embedding"):
                get_qianwen_embedding_dimensions(get_configured_embedding_model_name())
            with patch.dict(os.environ, {"QIANWEN_EMBEDDING_MODEL": "text-embedding-v4"}):
                self.assertEqual(get_qianwen_embedding_dimensions(get_configured_embedding_model_name()), 64)
        os.environ.pop("QIANWEN_EMBEDDING_DIMENSIONS")
        for legacy_model in ("text-embedding-v3", "text-embedding-v4"):
            self.assertEqual(get_qianwen_embedding_dimensions(legacy_model), 1024)

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

from esg_encoding.company_reports import build_company_report_content
from esg_encoding.file_manager import FileManager
from esg_encoding.models import DocumentContent, ReportContent, TextSegment
from esg_encoding.report_embeddings import rebuild_report_embeddings


def embedded_report(document, dimensions):
    report = ReportContent(document_id=document.document_id, document_content=document, embeddings=[])
    object.__setattr__(report, "_embedding_matrix", np.ones((len(document.segments), dimensions), dtype=np.float32))
    object.__setattr__(report, "_embedding_segment_ids", [segment.segment_id for segment in document.segments])
    object.__setattr__(report, "_embedding_model", f"qianwen:qwen3.7-text-embedding:{dimensions}")
    return report


class ReportEmbeddingTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.manager = FileManager(directory.name)
        environment = patch.dict(os.environ, {
            "EMBEDDING_PROVIDER": "qianwen",
            "QIANWEN_EMBEDDING_MODEL": "qwen3.7-text-embedding",
            "QIANWEN_EMBEDDING_DIMENSIONS": "2560",
        })
        environment.start()
        self.addCleanup(environment.stop)

    def save(self, file_id, dimensions):
        document = DocumentContent(
            document_id=file_id, file_path="unavailable.pdf", markdown_content="", content_revision=3,
            extraction_diagnostics={"status": "success"},
            segments=[TextSegment(
                segment_id="s1", page_number=108, position_y=0, content="Employee engagement: 87%",
                structured_data={"pdf_links": [{"source_page": 108, "target_page": 86}]},
            )],
        )
        self.manager.metadata["files"][file_id] = {"file_path": "unavailable.pdf"}
        return self.manager.save_report_artifacts(file_id, embedded_report(document, dimensions))

    def rebuild(self, file_id, info, embedder):
        rebuild_report_embeddings(file_id, info, manager=self.manager, embedder=embedder)

    def test_rebuild_does_not_need_pdf_or_an_existing_matrix(self):
        paths = self.save("old", 1024)
        segments = Path(paths["segments_path"])
        saved_bytes = segments.read_bytes()
        Path(paths["embeddings_path"]).unlink()
        embedder = Mock()
        embedder.embed_document.side_effect = lambda document: embedded_report(document, 2560)

        self.rebuild("old", {"file_path": "unavailable.pdf"}, embedder)

        artifacts = self.manager.load_report_artifacts("old")
        self.assertEqual(artifacts["embedding_matrix"].shape, (1, 2560))
        self.assertEqual(artifacts["embedding_model"], "qianwen:qwen3.7-text-embedding:2560")
        self.assertEqual(artifacts["content_revision"], 3)
        self.assertEqual(artifacts["segments"][0].structured_data["pdf_links"][0]["target_page"], 86)
        self.assertEqual(segments.read_bytes(), saved_bytes)

    def test_model_failure_preserves_previous_vectors(self):
        paths = self.save("old", 1024)
        vectors = Path(paths["embeddings_path"])
        saved_bytes = vectors.read_bytes()
        embedder = Mock()
        embedder.embed_document.side_effect = RuntimeError("model unavailable")

        with self.assertRaisesRegex(RuntimeError, "model unavailable"):
            self.rebuild("old", {}, embedder)

        self.assertEqual(vectors.read_bytes(), saved_bytes)

    def test_company_rebuilds_only_incompatible_reports(self):
        self.save("old", 1024)
        self.save("new", 2560)
        company = {"company_id": "acme", "report_ids": ["old", "new"]}
        embedder = Mock()
        embedder.embed_document.side_effect = lambda document: embedded_report(document, 2560)
        with patch("esg_encoding.company_reports.file_manager", self.manager):
            report, sources = build_company_report_content(
                company, rebuild_embeddings=lambda file_id, info: self.rebuild(file_id, info, embedder),
            )

        embedder.embed_document.assert_called_once()
        self.assertEqual(embedder.embed_document.call_args.args[0].document_id, "old")
        self.assertEqual([source["report_id"] for source in sources], ["old", "new"])
        self.assertEqual(getattr(report, "_semantic_retrieval_embedding_cache")[1].shape, (2, 2560))

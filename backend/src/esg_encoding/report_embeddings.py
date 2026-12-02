"""Rebuild report vectors from the saved OCR segments without touching the PDF."""

import numpy as np

from .embedding_settings import embedding_artifact_matches, get_embedding_artifact_identity
from .models import DocumentContent


def report_embeddings_are_current(artifacts: dict | None, model_name: str | None = None) -> bool:
    if not artifacts or not embedding_artifact_matches(artifacts.get("embedding_model"), model_name):
        return False
    matrix = artifacts.get("embedding_matrix")
    expected = get_embedding_artifact_identity(model_name)
    ids = [segment.segment_id for segment in (artifacts.get("segments") or [])]
    return (
        bool(ids)
        and isinstance(matrix, np.ndarray)
        and matrix.ndim == 2
        and matrix.shape[0] == len(ids)
        and matrix.shape[1] > 0
        and (not expected.startswith("qianwen:") or matrix.shape[1] == int(expected.rsplit(":", 1)[1]))
        and np.issubdtype(matrix.dtype, np.floating)
        and ids == artifacts.get("embedding_segment_ids")
        and all(ids)
        and len(set(ids)) == len(ids)
    )


def rebuild_report_embeddings(file_id, file_info, *, manager, embedder, model_name=None):
    saved = manager.load_report_artifacts(file_id, segments_only=True)
    if not saved:
        raise ValueError("Saved OCR segments are unavailable or inconsistent; reprocess the PDF first.")
    document = DocumentContent(
        document_id=file_id,
        file_path=str(file_info.get("file_path") or ""),
        segments=saved["segments"],
        markdown_content="",
        content_revision=saved["content_revision"],
        extraction_diagnostics=saved["extraction_diagnostics"],
    )
    report = embedder.embed_document(document)
    matrix = getattr(report, "_embedding_matrix", None)
    artifacts = {
        "segments": saved["segments"],
        "embedding_matrix": matrix,
        "embedding_segment_ids": getattr(report, "_embedding_segment_ids", None),
        "embedding_model": getattr(report, "_embedding_model", ""),
    }
    if not report_embeddings_are_current(artifacts, model_name) or not np.isfinite(matrix).all():
        raise ValueError("The embedding model returned an invalid report matrix.")
    manager.save_report_artifacts(file_id, report, embeddings_only=True)

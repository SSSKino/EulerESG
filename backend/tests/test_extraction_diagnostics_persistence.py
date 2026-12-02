import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from esg_encoding.file_manager import FileManager
from esg_encoding import company_reports, cross_analysis
from esg_encoding.content_extractor import (
    ContentExtractor,
    TableSecondPassCandidate,
    TableSecondPassPlan,
)
from esg_encoding.models import DocumentContent, ReportContent, TextSegment
from esg_encoding.services import common
from esg_encoding.services.report_service import _report_content_from_artifacts


def _report(diagnostics=None) -> ReportContent:
    segment = TextSegment(
        segment_id="table-1",
        content="| Year | Value |\n|---|---|\n| FY24 | 42 |",
        page_number=3,
        position_y=100.0,
        segment_type="table",
        source_table_id="table-1",
    )
    document = DocumentContent(
        document_id="report",
        file_path="report.pdf",
        segments=[segment],
        markdown_content=segment.content,
        extraction_diagnostics=diagnostics or {},
    )
    report = ReportContent(
        document_id="report",
        document_content=document,
        embeddings=[],
    )
    object.__setattr__(
        report,
        "_embedding_matrix",
        np.asarray([[0.25, 0.75]], dtype=np.float32),
    )
    object.__setattr__(report, "_embedding_segment_ids", ["table-1"])
    return report


def _candidate() -> TableSecondPassCandidate:
    return TableSecondPassCandidate(
        source_table_id="table-1",
        table_segment_id="table-1",
        page_number=3,
        bbox=None,
        reading_order=None,
        reasons=("low_structure_confidence",),
        conflict_count=0,
        rank_key=(),
    )


def _two_page_plan() -> TableSecondPassPlan:
    first = _candidate()
    second = TableSecondPassCandidate(
        source_table_id="table-2",
        table_segment_id="table-2",
        page_number=4,
        bbox=None,
        reading_order=None,
        reasons=("low_ocr_confidence",),
        conflict_count=0,
        rank_key=(),
    )
    return TableSecondPassPlan(
        total_tables=2,
        budget_tables=2,
        candidates=(first, second),
        selected_table_ids=("table-1", "table-2"),
        pages=(3, 4),
        render_zoom=2.0,
        prediction_options={
            3: {"max_new_tokens": 4096},
            4: {"max_new_tokens": 4096},
        },
    )


def _plan(
    *,
    candidate=True,
    selected=True,
    semantic_header_outcomes=(),
    budget_tables=1,
) -> TableSecondPassPlan:
    item = _candidate()
    return TableSecondPassPlan(
        total_tables=1,
        budget_tables=budget_tables,
        candidates=(item,) if candidate else (),
        selected_table_ids=(item.source_table_id,) if candidate and selected else (),
        pages=(item.page_number,) if candidate and selected else (),
        render_zoom=2.0,
        prediction_options={3: {"max_new_tokens": 4096}}
        if candidate and selected
        else {},
        semantic_header_outcomes=semantic_header_outcomes,
    )


class ExtractionDiagnosticsPersistenceTests(unittest.TestCase):
    def test_disabled_second_pass_has_complete_stable_schema(self):
        extractor = ContentExtractor()
        with patch.dict(
            "os.environ",
            {"REPORT_TABLE_SECOND_PASS_ENABLED": "false"},
        ), patch.object(
            extractor,
            "_select_table_second_pass_plan",
            return_value=_plan(),
        ), patch.object(
            extractor,
            "_run_paddleocr_vl_page_batch_queue",
        ) as queue_run:
            summary = extractor._run_table_second_pass(
                Path("disabled.pdf"),
                "doc",
                [],
            )

        queue_run.assert_not_called()
        self.assertEqual(summary["status"], "disabled")
        self.assertEqual(summary["reason"], "configuration_disabled")
        self.assertEqual(summary["selected_tables"], 0)
        self.assertEqual(summary["selected_table_ids"], [])
        self.assertEqual(summary["selected_pages"], [])
        self.assertEqual(summary["accepted_tables"], 0)
        self.assertEqual(summary["accepted_table_ids"], [])
        self.assertEqual(summary["rejected_tables"], 0)
        self.assertEqual(summary["rejected_table_ids"], [])
        self.assertEqual(summary["table_outcomes"], [])
        self.assertEqual(summary["successful_pages"], [])
        self.assertEqual(summary["failed_pages"], [])
        self.assertEqual(summary["prediction_options"], {})
        self.assertEqual(
            summary["candidate_details"][0]["selection_reason"],
            "second_pass_disabled",
        )

    def test_no_ocr_candidate_reasons_are_distinct(self):
        semantic_outcome = {
            "table_id": "table-1",
            "status": "rejected",
            "reason": "insufficient_semantic_header_evidence",
        }
        cases = (
            (
                _plan(candidate=False, selected=False, budget_tables=0),
                "no_actionable_tables",
            ),
            (
                _plan(
                    candidate=False,
                    selected=False,
                    semantic_header_outcomes=(semantic_outcome,),
                    budget_tables=0,
                ),
                "semantic_header_lane_only",
            ),
            (
                _plan(selected=False, budget_tables=0),
                "repair_budget_zero",
            ),
        )
        extractor = ContentExtractor()
        with patch.dict(
            "os.environ",
            {"REPORT_TABLE_SECOND_PASS_ENABLED": "true"},
        ):
            for plan, expected_reason in cases:
                with self.subTest(reason=expected_reason), patch.object(
                    extractor,
                    "_select_table_second_pass_plan",
                    return_value=plan,
                ), patch.object(
                    extractor,
                    "_run_paddleocr_vl_page_batch_queue",
                ) as queue_run:
                    summary = extractor._run_table_second_pass(
                        Path("no-candidate.pdf"),
                        "doc",
                        [],
                    )
                    queue_run.assert_not_called()
                    self.assertEqual(
                        summary["status"],
                        "completed_no_ocr_candidates",
                    )
                    self.assertEqual(summary["reason"], expected_reason)

    def test_failed_second_pass_records_all_selected_tables_and_options(self):
        extractor = ContentExtractor()
        plan = _plan()
        with patch.dict(
            "os.environ",
            {"REPORT_TABLE_SECOND_PASS_ENABLED": "true"},
        ), patch.object(
            extractor,
            "_select_table_second_pass_plan",
            return_value=plan,
        ), patch.object(
            extractor,
            "_run_paddleocr_vl_page_batch_queue",
            side_effect=RuntimeError("worker failed"),
        ):
            summary = extractor._run_table_second_pass(
                Path("failed.pdf"),
                "doc",
                [],
            )

        self.assertEqual(summary["status"], "failed")
        self.assertEqual(summary["reason"], "second_pass_execution_failed")
        self.assertEqual(summary["selected_table_ids"], ["table-1"])
        self.assertEqual(summary["accepted_table_ids"], [])
        self.assertEqual(summary["rejected_table_ids"], ["table-1"])
        self.assertEqual(summary["successful_pages"], [])
        self.assertEqual(summary["failed_pages"], [3])
        self.assertEqual(summary["prediction_options"], plan.prediction_options)
        self.assertEqual(
            summary["table_outcomes"][0]["reason"],
            "second_pass_failed",
        )

    def test_completed_second_pass_has_counts_ids_outcomes_and_reason(self):
        extractor = ContentExtractor()
        plan = _plan()
        apply_stats = {
            "selected_tables": 1,
            "selected_pages": [3],
            "accepted_tables": 1,
            "accepted_table_ids": ["table-1"],
            "rejected_tables": 0,
            "rejected_table_ids": [],
            "table_outcomes": [
                {
                    "table_id": "table-1",
                    "status": "accepted",
                    "reason": "quality_improved",
                    "trigger_reasons": ["low_structure_confidence"],
                }
            ],
            "no_match_tables": 0,
            "rejected_not_improved": 0,
            "rejected_incomplete": 0,
        }
        with patch.dict(
            "os.environ",
            {"REPORT_TABLE_SECOND_PASS_ENABLED": "true"},
        ), patch.object(
            extractor,
            "_select_table_second_pass_plan",
            return_value=plan,
        ), patch.object(
            extractor,
            "_run_paddleocr_vl_page_batch_queue",
            return_value={
                "markdown": "<!-- Page 3 -->\n\n| Year | Value |",
                "processed_pages": [3],
                "failed_pages": [],
            },
        ), patch.object(
            extractor,
            "_segments_from_markdown",
            return_value=[],
        ), patch.object(
            extractor,
            "_apply_table_second_pass",
            return_value=apply_stats,
        ):
            summary = extractor._run_table_second_pass(
                Path("completed.pdf"),
                "doc",
                [],
            )

        self.assertEqual(summary["status"], "completed")
        self.assertEqual(summary["reason"], "second_pass_completed")
        self.assertEqual(summary["selected_tables"], 1)
        self.assertEqual(summary["selected_table_ids"], ["table-1"])
        self.assertEqual(summary["accepted_tables"], 1)
        self.assertEqual(summary["accepted_table_ids"], ["table-1"])
        self.assertEqual(summary["rejected_tables"], 0)
        self.assertEqual(summary["rejected_table_ids"], [])
        self.assertEqual(summary["selected_pages"], [3])
        self.assertEqual(summary["successful_pages"], [3])
        self.assertEqual(summary["failed_pages"], [])
        self.assertEqual(summary["prediction_options"], plan.prediction_options)
        self.assertEqual(
            summary["candidate_details"][0]["selection_status"],
            "selected",
        )
        self.assertEqual(
            summary["table_outcomes"][0]["reason"],
            "quality_improved",
        )

    def test_partial_page_failure_filters_output_and_overrides_stale_acceptance(self):
        """A failed OCR page must not replace a first-pass table or look like no-match."""
        extractor = ContentExtractor()
        plan = _two_page_plan()
        successful_segment = TextSegment(
            segment_id="second-page-3",
            content="| Year | Value |\n|---|---|\n| FY24 | 42 |",
            page_number=3,
            position_y=10.0,
            segment_type="table",
            source_table_id="table-1",
        )
        failed_segment = TextSegment(
            segment_id="second-page-4",
            content="| Year | Value |\n|---|---|\n| FY24 | 999 |",
            page_number=4,
            position_y=10.0,
            segment_type="table",
            source_table_id="table-2",
        )
        apply_seen = {}

        def adversarial_apply(_first, second, _plan, **_kwargs):
            # Simulate a stale apply implementation that would claim both
            # tables improved.  The runner must correct the failed-page one.
            apply_seen["segments"] = list(second)
            return {
                "selected_tables": 2,
                "selected_pages": [3, 4],
                "accepted_tables": 2,
                "accepted_table_ids": ["table-1", "table-2"],
                "rejected_tables": 0,
                "rejected_table_ids": [],
                "table_outcomes": [
                    {
                        "table_id": "table-1",
                        "page_number": 3,
                        "status": "accepted",
                        "reason": "quality_improved",
                    },
                    {
                        "table_id": "table-2",
                        "page_number": 4,
                        "status": "accepted",
                        "reason": "quality_improved",
                    },
                ],
                "no_match_tables": 0,
            }

        with patch.dict(
            "os.environ",
            {"REPORT_TABLE_SECOND_PASS_ENABLED": "true"},
        ), patch.object(
            extractor,
            "_select_table_second_pass_plan",
            return_value=plan,
        ), patch.object(
            extractor,
            "_run_paddleocr_vl_page_batch_queue",
            return_value={
                "markdown": "<!-- Page 3 -->\n\nvalid\n\n<!-- Page 4 -->\n\nstale",
                "table_records": [
                    {"table_id": "table-1", "page_number": 3},
                    {"table_id": "table-2", "page_number": 4},
                ],
                "processed_pages": [3],
                "failed_pages": [4],
            },
        ), patch.object(
            extractor,
            "_segments_from_markdown",
            return_value=[successful_segment, failed_segment],
        ), patch.object(
            extractor,
            "_prefer_structured_table_records",
        ) as prefer_records, patch.object(
            extractor,
            "_apply_table_second_pass",
            side_effect=adversarial_apply,
        ):
            summary = extractor._run_table_second_pass(
                Path("partial-failure.pdf"),
                "doc",
                [],
            )

        self.assertEqual(apply_seen["segments"], [successful_segment])
        passed_records = prefer_records.call_args.args[1]
        self.assertEqual(passed_records, [{"table_id": "table-1", "page_number": 3}])
        self.assertEqual(summary["successful_pages"], [3])
        self.assertEqual(summary["failed_pages"], [4])
        self.assertEqual(summary["selected_tables"], 2)
        self.assertEqual(summary["accepted_table_ids"], ["table-1"])
        self.assertEqual(summary["rejected_table_ids"], ["table-2"])
        self.assertEqual(
            summary["accepted_tables"] + summary["rejected_tables"],
            summary["selected_tables"],
        )
        failed_outcome = next(
            item for item in summary["table_outcomes"] if item["table_id"] == "table-2"
        )
        self.assertEqual(failed_outcome["status"], "rejected")
        self.assertEqual(failed_outcome["reason"], "ocr_page_failed")
        self.assertEqual(failed_outcome["underlying_reason"], "quality_improved")
        self.assertNotEqual(failed_outcome["reason"], "no_unique_compatible_match")

    def test_missing_processed_pages_falls_back_to_selected_minus_failed(self):
        extractor = ContentExtractor()
        plan = _two_page_plan()
        apply_stats = {
            "table_outcomes": [
                {
                    "table_id": "table-1",
                    "page_number": 3,
                    "status": "accepted",
                    "reason": "quality_improved",
                },
                {
                    "table_id": "table-2",
                    "page_number": 4,
                    "status": "rejected",
                    "reason": "no_unique_compatible_match",
                },
            ],
            "accepted_table_ids": ["table-1"],
            "rejected_table_ids": ["table-2"],
        }
        successful_segment = TextSegment(
            segment_id="second-page-3-fallback",
            content="table",
            page_number=3,
            position_y=10.0,
            segment_type="table",
            source_table_id="table-1",
        )
        with patch.dict(
            "os.environ",
            {"REPORT_TABLE_SECOND_PASS_ENABLED": "true"},
        ), patch.object(
            extractor,
            "_select_table_second_pass_plan",
            return_value=plan,
        ), patch.object(
            extractor,
            "_run_paddleocr_vl_page_batch_queue",
            return_value={
                "markdown": "<!-- Page 3 -->\n\ntable",
                "failed_pages": [4],
            },
        ), patch.object(
            extractor,
            "_segments_from_markdown",
            return_value=[successful_segment],
        ), patch.object(
            extractor,
            "_apply_table_second_pass",
            return_value=apply_stats,
        ):
            summary = extractor._run_table_second_pass(
                Path("missing-processed-pages.pdf"),
                "doc",
                [],
            )

        self.assertEqual(summary["successful_pages"], [3])
        self.assertEqual(summary["failed_pages"], [4])
        failed_outcome = next(
            item for item in summary["table_outcomes"] if item["table_id"] == "table-2"
        )
        self.assertEqual(failed_outcome["reason"], "ocr_page_failed")
        self.assertEqual(summary["accepted_table_ids"], ["table-1"])
        self.assertEqual(summary["rejected_table_ids"], ["table-2"])

    def test_extractor_attaches_final_second_pass_summary_to_document(self):
        second_pass = {
            "enabled": True,
            "selected_tables": 2,
            "accepted_tables": 1,
            "accepted_table_ids": ["table-1"],
            "no_match_tables": 1,
            "rejected_not_improved": 0,
            "rejected_incomplete": 0,
        }
        with tempfile.TemporaryDirectory() as directory:
            pdf_path = Path(directory) / "report.pdf"
            pdf_path.write_bytes(b"%PDF-1.4\n")
            extractor = ContentExtractor()
            with patch.dict(
                "os.environ",
                {"REPORT_ADAPTIVE_PAGE_ROUTING_ENABLED": "false"},
            ), patch.object(
                extractor,
                "_run_paddleocr_vl_page_batch_queue",
                return_value={
                    "markdown": "<!-- Page 1 -->\n\nNarrative evidence.",
                    "table_records": [],
                },
            ), patch.object(
                extractor,
                "_run_table_second_pass",
                return_value=dict(second_pass),
            ), patch.object(
                extractor,
                "_stitch_continued_tables",
            ):
                document = extractor.extract_pdf(str(pdf_path))

        self.assertEqual(
            document.extraction_diagnostics,
            {
                "schema_version": 1,
                "table_second_pass": second_pass,
            },
        )

    def test_diagnostics_round_trip_through_artifacts_and_file_metadata(self):
        diagnostics = {
            "schema_version": 1,
            "table_second_pass": {
                "selected_tables": 2,
                "selected_table_ids": ["table-1", "table-2"],
                "accepted_tables": 1,
                "accepted_table_ids": ["table-1"],
                "rejected_tables": 1,
                "rejected_table_ids": ["table-2"],
                "table_outcomes": [
                    {
                        "table_id": "table-1",
                        "status": "accepted",
                        "reason": "quality_improved",
                    },
                    {
                        "table_id": "table-2",
                        "status": "rejected",
                        "reason": "quality_not_improved",
                        "trigger_reasons": ["low_structure_confidence"],
                    },
                ],
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            manager = FileManager(directory)
            manager.metadata["files"]["report"] = {"file_id": "report"}

            paths = manager.save_report_artifacts("report", _report(diagnostics))
            loaded = manager.load_report_artifacts("report")

            self.assertIsNotNone(loaded)
            self.assertEqual(loaded["extraction_diagnostics"], diagnostics)
            self.assertEqual(
                manager.metadata["files"]["report"]["extraction_diagnostics"],
                diagnostics,
            )
            persisted_meta = json.loads(
                Path(paths["embeddings_meta_path"]).read_text(encoding="utf-8")
            )
            self.assertEqual(persisted_meta["extraction_diagnostics"], diagnostics)

            restored = _report_content_from_artifacts(
                {"file_id": "report", "file_path": "report.pdf"},
                loaded,
            )
            self.assertEqual(
                restored.document_content.extraction_diagnostics,
                diagnostics,
            )

    def test_legacy_artifact_without_diagnostics_loads_with_empty_mapping(self):
        with tempfile.TemporaryDirectory() as directory:
            manager = FileManager(directory)
            manager.metadata["files"]["report"] = {"file_id": "report"}
            paths = manager.save_report_artifacts("report", _report())

            meta_path = Path(paths["embeddings_meta_path"])
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            meta.pop("extraction_diagnostics", None)
            meta_path.write_text(
                json.dumps(meta, ensure_ascii=False),
                encoding="utf-8",
            )
            manager.metadata["files"]["report"].pop(
                "extraction_diagnostics", None
            )

            loaded = manager.load_report_artifacts("report")

            self.assertIsNotNone(loaded)
            self.assertEqual(loaded["extraction_diagnostics"], {})

    def test_artifact_meta_without_diagnostics_falls_back_to_file_metadata(self):
        diagnostics = {
            "schema_version": 1,
            "table_second_pass": {"status": "completed"},
        }
        with tempfile.TemporaryDirectory() as directory:
            manager = FileManager(directory)
            manager.metadata["files"]["report"] = {"file_id": "report"}
            paths = manager.save_report_artifacts("report", _report(diagnostics))
            meta_path = Path(paths["embeddings_meta_path"])
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            meta.pop("extraction_diagnostics", None)
            meta_path.write_text(json.dumps(meta), encoding="utf-8")

            loaded = manager.load_report_artifacts("report")

            self.assertIsNotNone(loaded)
            self.assertEqual(loaded["extraction_diagnostics"], diagnostics)

    def test_common_artifact_and_enhanced_loaders_preserve_diagnostics(self):
        diagnostics = {
            "schema_version": 1,
            "table_second_pass": {"status": "completed"},
        }
        with tempfile.TemporaryDirectory() as directory:
            manager = FileManager(directory)
            manager.metadata["files"]["report"] = {
                "file_id": "report",
                "file_path": "report.pdf",
            }
            manager.save_report_artifacts("report", _report(diagnostics))
            with patch.object(common, "file_manager", manager), patch.object(
                common,
                "system_components",
                {"current_report": None},
            ):
                _assessment, loaded = common._load_specific_report_context(
                    "report"
                )

            self.assertIsNotNone(loaded)
            self.assertEqual(
                loaded.document_content.extraction_diagnostics,
                diagnostics,
            )
            assessment = SimpleNamespace(
                report_id="report",
                total_metrics_analyzed=0,
                overall_compliance_score=0.0,
                disclosure_summary={},
                metric_analyses=[],
            )
            enhanced = common._create_enhanced_knowledge_base(
                assessment,
                loaded,
            )
            self.assertEqual(
                enhanced.document_content.extraction_diagnostics,
                diagnostics,
            )

    def test_company_and_cross_analysis_loaders_preserve_diagnostics(self):
        diagnostics = {
            "schema_version": 1,
            "table_second_pass": {"status": "completed"},
        }
        with tempfile.TemporaryDirectory() as directory:
            manager = FileManager(directory)
            manager.metadata["files"]["report"] = {
                "file_id": "report",
                "file_path": "report.pdf",
                "original_name": "Report.pdf",
            }
            manager.save_report_artifacts("report", _report(diagnostics))

            with patch.object(company_reports, "file_manager", manager):
                combined, _sources = company_reports.build_company_report_content(
                    {"company_id": "company", "report_ids": ["report"]}
                )
            self.assertEqual(
                combined.document_content.extraction_diagnostics,
                {
                    "schema_version": 1,
                    "source_report_diagnostics": {"report": diagnostics},
                },
            )

            with patch.object(
                cross_analysis,
                "EMB_DIR",
                manager.embeddings_outputs,
            ), patch.object(
                cross_analysis,
                "UPLOADS_DIR",
                manager.base_dir,
            ), patch.object(
                cross_analysis,
                "file_manager",
                manager,
            ), patch.dict(
                cross_analysis._artifact_cache,
                {},
                clear=True,
            ), patch.dict(
                cross_analysis._report_content_cache,
                {},
                clear=True,
            ):
                loaded = cross_analysis._get_report_content("report")
            self.assertEqual(
                loaded.document_content.extraction_diagnostics,
                diagnostics,
            )


if __name__ == "__main__":
    unittest.main()

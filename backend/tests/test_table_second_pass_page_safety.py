from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import patch

from esg_encoding.content_extractor import ContentExtractor
from tests.test_table_second_pass import _table_family


class TableSecondPassPageSafetyTests(unittest.TestCase):
    def test_failed_page_cannot_replace_original_even_when_quality_improves(self):
        for page_result, accepted in [
            ({"processed_pages": [3], "failed_pages": [4]}, ["first-3"]),
            ({"processed_pages": ["3", "4"], "failed_pages": ["4"]}, ["first-3"]),
            ({"failed_pages": [4]}, ["first-3"]),
            ({"processed_pages": [], "failed_pages": [4]}, []),
        ]:
            with self.subTest(page_result=page_result):
                extractor = ContentExtractor()
                first = []
                second = []
                for page in (3, 4):
                    first.extend(_table_family(
                        extractor, f"first-{page}", page=page,
                        review_status="needs_review",
                        reasons=("low_structure_confidence",),
                        structure_confidence=0.40, ocr_confidence=0.50,
                    ))
                    second.extend(_table_family(extractor, f"second-{page}", page=page))
                plan = extractor._select_table_second_pass_plan(first, max_ratio=1.0)
                original = {segment.segment_id: deepcopy(segment) for segment in first}

                # Prove the stale page output would actually be accepted without
                # the page-success gate; do not mock the replacement algorithm.
                control = deepcopy(first)
                control_stats = extractor._apply_table_second_pass(control, second, plan)
                self.assertEqual(set(control_stats["accepted_table_ids"]), {"first-3", "first-4"})

                with (
                    patch.dict("os.environ", {"REPORT_TABLE_SECOND_PASS_ENABLED": "true"}),
                    patch.object(extractor, "_select_table_second_pass_plan", return_value=plan),
                    patch.object(extractor, "_run_paddleocr_vl_page_batch_queue", return_value={
                        "markdown": "valid-looking OCR table output", **page_result,
                    }),
                    patch.object(extractor, "_segments_from_markdown", return_value=second),
                ):
                    summary = extractor._run_table_second_pass(Path("report.pdf"), "report", first)

                self.assertEqual(summary["accepted_table_ids"], accepted)
                self.assertEqual(summary["selected_tables"], 2)
                self.assertEqual(summary["accepted_tables"] + summary["rejected_tables"], 2)
                self.assertEqual(summary["no_match_tables"], 0)
                for segment in first:
                    if segment.source_table_id in accepted:
                        self.assertEqual(segment.parse_pass, 2)
                    else:
                        self.assertEqual(segment, original[segment.segment_id])
                        self.assertEqual(segment.parse_pass, 1)
                for outcome in summary["table_outcomes"]:
                    if outcome["table_id"] not in accepted:
                        self.assertEqual(outcome["reason"], "ocr_page_failed")


if __name__ == "__main__":
    unittest.main()

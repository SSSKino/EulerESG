from __future__ import annotations

import unittest

from esg_encoding.content_extractor import ContentExtractor


class TableEnrichmentConfidenceTests(unittest.TestCase):
    def setUp(self):
        self.extractor = ContentExtractor()

    def enrich(self, table, *, note=None, reason=None):
        family = self.extractor._segments_from_markdown(table, "confidence")
        if note or reason:
            for segment in family:
                if note:
                    segment.structured_data.setdefault("quality_notes", []).append(note)
                if reason:
                    segment.structured_data.setdefault("quality_reasons", []).append(reason)
                    segment.review_status = "needs_review"
        self.extractor._enrich_table_segments_from_records(
            family,
            [{
                "table_id": "record-1",
                "pred_html": table,
                "page_number": 1,
                "bbox": [0.1, 0.1, 0.9, 0.9],
                "structure_confidence": 0.99,
                "ocr_confidence": 0.99,
            }],
        )
        self.assertTrue(family)
        for segment in family:
            self.assertEqual(segment.structured_data.get("table_record_id"), "record-1")
        return family

    def test_high_ocr_confidence_does_not_verify_inferred_headers(self):
        table = (
            "<table><tr><td>Metric</td><td>FY24</td></tr>"
            "<tr><td>Energy</td><td>12</td></tr></table>"
        )
        for segment in self.enrich(table):
            self.assertIn("inferred_header_structure", segment.structured_data["quality_notes"])
            self.assertEqual(segment.review_status, "unverified")
            self.assertEqual(segment.structured_data["review_status"], "unverified")

    def test_existing_uncertainty_note_survives_confident_enrichment(self):
        table = (
            "<table><tr><th>Metric</th><th>FY24</th></tr>"
            "<tr><td>Energy</td><td>12</td></tr></table>"
        )
        for segment in self.enrich(table, note="unverified_source_semantics"):
            self.assertIn("unverified_source_semantics", segment.structured_data["quality_notes"])
            self.assertEqual(segment.review_status, "unverified")

    def test_confirmed_headers_with_confident_ocr_can_be_verified(self):
        table = (
            "<table><tr><th>Metric</th><th>FY24</th></tr>"
            "<tr><td>Energy</td><td>12</td></tr></table>"
        )
        for segment in self.enrich(table):
            self.assertEqual(segment.review_status, "verified")
            self.assertEqual(segment.structured_data["quality_notes"], [])

    def test_review_reasons_keep_priority_over_uncertainty_notes(self):
        table = (
            "<table><tr><td>Metric</td><td>FY24</td></tr>"
            "<tr><td>Energy</td><td>12</td></tr></table>"
        )
        for segment in self.enrich(table, reason="conflicting_year_scope"):
            self.assertEqual(segment.review_status, "needs_review")
            self.assertIn("conflicting_year_scope", segment.structured_data["quality_reasons"])


if __name__ == "__main__":
    unittest.main()

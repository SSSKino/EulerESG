from __future__ import annotations

import unittest
from unittest.mock import patch

from esg_encoding.content_extractor import ContentExtractor


class TableSemanticsPerformanceTests(unittest.TestCase):
    def setUp(self):
        self.extractor = ContentExtractor()

    def test_large_table_parses_once_and_preserves_all_annual_values(self):
        table = (
            "<table><tr><td>Metric</td><td>Unit</td>"
            "<td>FY22</td><td>FY23</td><td>FY24</td></tr>"
            + "".join(
                f"<tr><td>Energy {index}</td><td>GJ</td>"
                "<td>11</td><td>12</td><td>13</td></tr>"
                for index in range(80)
            )
            + "</table>"
        )
        with (
            patch.object(
                self.extractor, "_parse_table_details",
                wraps=self.extractor._parse_table_details,
            ) as parse,
            patch.object(
                self.extractor, "_table_header_row_profile",
                wraps=self.extractor._table_header_row_profile,
            ) as profile,
            patch.object(
                self.extractor, "_normalized_table_header_leaf",
                wraps=self.extractor._normalized_table_header_leaf,
            ) as leaf,
        ):
            segments = self.extractor._segments_from_markdown(table, "large")

        self.assertEqual(parse.call_count, 1)
        self.assertLessEqual(profile.call_count, 6)
        self.assertEqual(leaf.call_count, 5)
        parent = next(item for item in segments if item.segment_type == "table")
        self.assertEqual(parent.structured_data["header_row_indices"], [0])
        annual = [
            item for item in segments
            if item.segment_type == "table_cell"
            and item.structured_data.get("year") is not None
        ]
        self.assertEqual(len(annual), 80 * 3)
        for index in range(80):
            values = {
                item.structured_data["year"]: (item.value_text, item.unit)
                for item in annual if item.row_header == f"Energy {index}"
            }
            self.assertEqual(values, {
                2022: ("11", "GJ"), 2023: ("12", "GJ"), 2024: ("13", "GJ"),
            })

    def test_reparse_after_ocr_correction_does_not_reuse_old_values(self):
        table = (
            "<table><tr><td>Metric</td><td>Unit</td><td>FY24</td></tr>"
            "<tr><td>Energy</td><td>GJ</td><td>13</td></tr></table>"
        )
        original = self.extractor._segments_from_markdown(table, "report")
        corrected = self.extractor._segments_from_markdown(
            table.replace("FY24", "FY25").replace(">13<", ">17<"), "report"
        )
        def annual(segments):
            return [
                (item.structured_data["year"], item.value_text)
                for item in segments
                if item.segment_type == "table_cell"
                and item.structured_data.get("year") is not None
            ]
        self.assertEqual(annual(original), [(2024, "13")])
        self.assertEqual(annual(corrected), [(2025, "17")])

    def test_late_explicit_th_still_prevents_ambiguous_header_inference(self):
        table = (
            "<table><tr><td>Metric</td><td>FY24</td></tr>"
            + "<tr><td>Energy</td><td>12</td></tr>" * 8
            + '<tr><th scope="row">Water</th><td>23</td></tr></table>'
        )
        rows, _, quality = self.extractor._parse_table_details(table)
        self.assertIn("missing_header", quality["reasons"])
        self.assertEqual(quality["header_model"]["data_row_indices"], list(range(len(rows))))

    def test_probe_includes_three_header_levels_and_two_section_rows(self):
        table = (
            '<table><tr><td rowspan="3">Facility</td><td colspan="4">Emissions</td></tr>'
            '<tr><td colspan="2">Direct</td><td colspan="2">Indirect</td></tr>'
            "<tr><td>FY23</td><td>FY24</td><td>FY23</td><td>FY24</td></tr>"
            '<tr><td colspan="5">Regional operations</td></tr>'
            '<tr><td colspan="5">Manufacturing locations</td></tr>'
            "<tr><td>Plant A</td><td>1</td><td>2</td><td>3</td><td>4</td></tr>"
            "</table>"
        )
        segments = self.extractor._segments_from_markdown(table, "multilevel")
        parent = next(item for item in segments if item.segment_type == "table")
        self.assertEqual(parent.structured_data["header_row_indices"], [0, 1, 2])
        row_indices = [
            item.structured_data["row_index"] for item in segments
            if item.segment_type == "table_row"
        ]
        self.assertEqual(row_indices, [3, 4, 5])
        direct_latest = next(
            item for item in segments
            if item.segment_type == "table_cell" and item.value_text == "2"
        )
        self.assertEqual(direct_latest.header_path, ["Emissions", "Direct", "FY24"])
        self.assertEqual(direct_latest.structured_data["year"], 2024)


if __name__ == "__main__":
    unittest.main()

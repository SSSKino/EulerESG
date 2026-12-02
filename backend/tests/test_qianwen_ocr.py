import base64
import json
import os
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import fitz
import httpx
from httpx import Client

from esg_encoding.content_extractor import ContentExtractor
from esg_encoding.exceptions import ContentExtractionError
from esg_encoding.qianwen_ocr import EMPTY_PAGE, extract_pdf_pages, get_report_ocr_provider


class QianwenOCRTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "report.pdf"
        with fitz.open() as pdf:
            for width in (180, 190, 200):
                page = pdf.new_page(width=width, height=300)
                if width == 180:
                    page.insert_text((15, 48), "Employee engagement")
            pdf[0].insert_link({
                "kind": fitz.LINK_GOTO, "from": fitz.Rect(15, 33, 150, 56),
                "page": 1, "to": fitz.Point(0, 42),
            })
            pdf.save(self.path)
        env = patch.dict(os.environ, {
            "REPORT_OCR_PROVIDER": "qianwen", "QIANWEN_API_KEY": "fake-ocr-key",
            "QIANWEN_OCR_DPI": "72", "QIANWEN_OCR_CONCURRENCY": "2",
            "REPORT_LINK_RESOLUTION_ENABLED": "true",
        })
        env.start()
        self.addCleanup(env.stop)

    def patch_client(self, handler):
        return patch("esg_encoding.qianwen_ocr.httpx.Client", side_effect=lambda **options: Client(
            transport=httpx.MockTransport(handler), **options,
        ))

    def test_preserves_physical_pages_tables_and_internal_links_without_paddle(self):
        table = "| Metric | FY2023 | FY2024 |\n| --- | --- | --- |\n| Employee engagement | 84% | 87% |"
        second_returned = threading.Event()
        progress = []

        def handler(request):
            self.assertEqual(str(request.url), "https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions")
            self.assertEqual(request.headers["authorization"], "Bearer fake-ocr-key")
            body = json.loads(request.content)
            self.assertEqual(body["model"], "qwen3.5-ocr")
            image_part = body["messages"][0]["content"][0]
            image = image_part["image_url"]["url"]
            self.assertTrue(image.startswith("data:image/png;base64,"))
            width = struct.unpack(">I", base64.b64decode(image.split(",", 1)[1])[16:20])[0]
            if width == 180:
                self.assertTrue(second_returned.wait(3))
                text = "<!-- Page 97 -->\n\nEmployee engagement"
            elif width == 190:
                second_returned.set()
                text = f"```markdown\n{table}\n```"
            else:
                self.assertEqual(width, 200)
                text = EMPTY_PAGE
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": text}}]})

        extractor = ContentExtractor()
        extractor.progress_callback = lambda **data: progress.append(data)
        with self.patch_client(handler), patch.object(extractor, "_run_paddleocr_vl_page_batch_queue") as paddle:
            result = extractor.extract_pdf(str(self.path))

        paddle.assert_not_called()
        self.assertEqual(result.extraction_diagnostics["ocr_model"], "qwen3.5-ocr")
        self.assertEqual(result.extraction_diagnostics["pages_done"], 3)
        self.assertEqual(result.extraction_diagnostics["pages_without_readable_text"], [3])
        self.assertEqual({segment.page_number for segment in result.segments}, {1, 2})
        cells = [segment for segment in result.segments if segment.segment_type == "table_cell"]
        self.assertIn(("FY2024", "87%"), [(cell.col_header, cell.value_text) for cell in cells])
        self.assertTrue(all(cell.structured_data["parser"] == "qwen3.5-ocr" for cell in cells))
        links = [link for segment in result.segments for link in (segment.structured_data or {}).get("pdf_links", [])]
        self.assertTrue(any(link["source_page"] == 1 and link["target_page"] == 2 for link in links))
        self.assertEqual([event["extra"]["pages_done"] for event in progress if event["stage"] == "ocr_batch_processing"], [1, 2, 3])

    def test_rejects_truncated_page_without_retrying_or_processing_more_pages(self):
        calls = []

        def handler(request):
            calls.append(request.url)
            finish_reason = "stop" if len(calls) == 1 else "length"
            return httpx.Response(200, json={"choices": [{"finish_reason": finish_reason, "message": {"content": "partial"}}]})

        with patch.dict(os.environ, {"QIANWEN_OCR_CONCURRENCY": "1"}), self.patch_client(handler):
            with self.assertRaisesRegex(ContentExtractionError, "Page 2/3.*truncated"):
                extract_pdf_pages(self.path)
        self.assertEqual(len(calls), 2)

    def test_empty_response_is_not_a_blank_page(self):
        with self.patch_client(lambda _: httpx.Response(200, json={"choices": [
            {"finish_reason": "stop", "message": {"content": " "}},
        ]})):
            with self.assertRaisesRegex(ContentExtractionError, "returned no transcription"):
                extract_pdf_pages(self.path)

    def test_local_provider_is_default_and_invalid_values_are_not_silent(self):
        for value in ("", "paddle"):
            with patch.dict(os.environ, {"REPORT_OCR_PROVIDER": value}):
                self.assertEqual(get_report_ocr_provider(), "paddle")
        with patch.dict(os.environ, {"REPORT_OCR_PROVIDER": "unknown"}):
            with self.assertRaisesRegex(ValueError, "REPORT_OCR_PROVIDER"):
                get_report_ocr_provider()

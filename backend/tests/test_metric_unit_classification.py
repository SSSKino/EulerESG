from __future__ import annotations

import unittest
from dataclasses import replace
from unittest.mock import patch

from esg_encoding.models import (
    DocumentContent,
    ESGMetric,
    MetricCategory,
    MetricSource,
    ProcessingConfig,
    ReportContent,
    RetrievalResult,
    SemanticExpansion,
    TextSegment,
)
from esg_encoding.retrieval.dual_channel import DualChannelRetriever
from esg_encoding.retrieval.keyword import KeywordRetriever
from esg_encoding.retrieval.metric_profile import (
    best_alias_matches,
    content_contains_alias,
    _profile_candidate_score,
    _profile_from_dict,
    build_metric_retrieval_profile,
)
from esg_encoding.retrieval.scoring import (
    _is_quantitative_metric,
    _normalize_metric_unit,
    _qualitative_relevance_adjustment,
    _synthesize_qualitative_clusters,
)


def _sasb_metric(
    *,
    unit: str | None,
    sasb_category: str,
    sasb_type: str = "Sustainability Disclosure Topics & Metrics",
) -> ESGMetric:
    """Build the same field shape produced by SASB metric JSON loading."""
    return ESGMetric(
        metric_id="FB-AG-110a.2",
        metric_name=(
            "Discussion of long- and short-term strategy or plan to manage "
            "Scope 1 emissions"
        ),
        metric_code="FB-AG-110a.2",
        category=MetricCategory.ENVIRONMENTAL,
        source=MetricSource.SASB,
        keywords=["Scope 1 emissions", "emissions reduction targets"],
        unit=unit,
        sasb_category=sasb_category,
        sasb_type=sasb_type,
        sasb_topic="Greenhouse Gas Emissions",
    )


def _narrative_metric_without_numbers() -> ESGMetric:
    return ESGMetric(
        metric_id="CG-AA-governance",
        metric_name="Description of governance approach to data security risks",
        metric_code="CG-AA-governance",
        category=MetricCategory.GOVERNANCE,
        source=MetricSource.SASB,
        keywords=["governance approach", "data security risks"],
        unit="n/a",
        sasb_category="Discussion and Analysis",
        sasb_type="Sustainability Disclosure Topics & Metrics",
        sasb_topic="Data Security",
    )


class MetricUnitClassificationTests(unittest.TestCase):
    def test_sasb_missing_unit_markers_are_qualitative(self):
        placeholders = [
            None,
            "",
            "   ",
            "n/a",
            "N / A",
            "N.A.",
            "na",
            "none",
            "null",
            "-",
            "--",
            "–",
            "—",
            "not applicable",
            "Not Available",
            "not reported",
            "not specified",
        ]
        for unit in placeholders:
            with self.subTest(unit=unit):
                metric = _sasb_metric(
                    unit=unit,
                    sasb_category="Discussion and Analysis",
                )
                self.assertEqual(_normalize_metric_unit(unit), "")
                self.assertFalse(_is_quantitative_metric(metric))

    def test_real_unit_or_explicit_quantitative_metadata_remains_quantitative(self):
        real_unit = _sasb_metric(
            unit="Gigajoules (GJ)",
            sasb_category="Discussion and Analysis",
        )
        explicit_category = _sasb_metric(unit="n/a", sasb_category="Quantitative")
        explicit_type = _sasb_metric(
            unit="not applicable",
            sasb_category="Discussion and Analysis",
            sasb_type="Quantitative metric",
        )

        self.assertTrue(_is_quantitative_metric(real_unit))
        self.assertTrue(_is_quantitative_metric(explicit_category))
        self.assertTrue(_is_quantitative_metric(explicit_type))

    def test_na_unit_uses_qualitative_narrative_adjustment(self):
        metric = _sasb_metric(
            unit="n/a",
            sasb_category="Discussion and Analysis",
        )
        score = _qualitative_relevance_adjustment(
            metric,
            (
                "Our Scope 1 emissions policy defines governance oversight, "
                "a reduction strategy and annual performance review."
            ),
            ["scope 1 emissions", "reduction strategy"],
            segment_type="paragraph_cluster",
        )

        self.assertGreater(score, 0.20)

    def test_na_unit_allows_qualitative_cluster_synthesis(self):
        metric = _sasb_metric(
            unit="n/a",
            sasb_category="Discussion and Analysis",
        )
        segments = [
            TextSegment(
                segment_id="heading",
                content="Scope 1 emissions strategy",
                page_number=12,
                position_x=40.0,
                position_y=100.0,
                segment_type="heading",
            ),
            TextSegment(
                segment_id="body",
                content=(
                    "Our Scope 1 emissions reduction strategy is governed by "
                    "the sustainability committee and reviewed annually."
                ),
                page_number=12,
                position_x=40.0,
                position_y=145.0,
                segment_type="body_text",
            ),
        ]
        report = ReportContent(
            document_id="sasb-report",
            document_content=DocumentContent(
                document_id="sasb-report",
                file_path="sasb-report.pdf",
                segments=segments,
                markdown_content="",
            ),
        )
        base_results = [
            RetrievalResult(
                segment_id=segment.segment_id,
                content=segment.content,
                page_number=segment.page_number,
                score=0.6,
                retrieval_type="keyword",
                matched_keywords=["scope 1 emissions"],
                metric_id=metric.metric_id,
            )
            for segment in segments
        ]

        clusters = _synthesize_qualitative_clusters(
            report,
            metric,
            base_results,
            ["scope 1 emissions", "reduction strategy"],
        )

        self.assertEqual(len(clusters), 1)
        self.assertEqual(clusters[0].retrieval_type, "qualitative_cluster")
        self.assertIn("Scope 1 emissions strategy", clusters[0].content)
        self.assertIn("reviewed annually", clusters[0].content)

    def test_generated_profile_filters_na_unit_and_expected_units(self):
        profile = _profile_from_dict(
            {
                "metric_id": "FB-AG-110a.2",
                "metric_code": "FB-AG-110a.2",
                "metric": "Description of Scope 1 emissions strategy",
                "unit": "n/a",
                "disclosure_type": "qualitative",
                "evidence_hints": {
                    "requires_numeric_value": False,
                    "requires_unit": False,
                },
                "extraction_hints": {
                    "value_type": "text",
                    "expected_units": ["n/a", "not applicable", "--"],
                },
            }
        )

        self.assertEqual(profile.unit, "")
        self.assertEqual(profile.expected_units, [])
        self.assertFalse(profile.evidence_hints["requires_numeric_value"])
        self.assertFalse(profile.evidence_hints["requires_unit"])

    def test_fallback_profile_filters_na_unit_and_does_not_unit_match(self):
        metric = _sasb_metric(
            unit="n/a",
            sasb_category="Discussion and Analysis",
        )
        with patch(
            "esg_encoding.retrieval.metric_profile.find_metric_profile",
            return_value=None,
        ):
            profile = build_metric_retrieval_profile(metric)

        self.assertEqual(profile.unit, "")
        self.assertEqual(profile.expected_units, [])
        self.assertEqual(_profile_candidate_score(metric, profile), 100.0)

    def test_fallback_profile_drops_standalone_na_keywords_from_retrieval_channels(self):
        """A metadata placeholder must not become an alias or query signal."""
        metric = _narrative_metric_without_numbers().model_copy(
            update={
                "keywords": [
                    "governance approach",
                    "n/a",
                    "Not Applicable",
                    "NA disclosure process",
                ],
            }
        )
        with patch(
            "esg_encoding.retrieval.metric_profile.find_metric_profile",
            return_value=None,
        ):
            profile = build_metric_retrieval_profile(metric)

        normalized_aliases = {alias.casefold() for alias in profile.aliases}
        normalized_bm25 = {term.casefold() for term in profile.bm25_terms}
        self.assertNotIn("n/a", normalized_aliases)
        self.assertNotIn("not applicable", normalized_aliases)
        self.assertNotIn("n/a", normalized_bm25)
        self.assertNotIn("not applicable", normalized_bm25)
        # A real phrase containing the letters "NA" is not a placeholder.
        self.assertIn("na disclosure process", normalized_aliases)
        self.assertIn("na disclosure process", normalized_bm25)
        self.assertNotIn("n/a", profile.dense_query.casefold())
        self.assertIn("na disclosure process", profile.dense_query.casefold())

        unrelated = "Unrelated metric status: N/A"
        self.assertFalse(content_contains_alias(unrelated, "n/a"))
        self.assertEqual(best_alias_matches(unrelated, ["n/a"]), [])
        self.assertTrue(
            content_contains_alias("The NA disclosure process is documented", "NA disclosure process")
        )

    def test_generated_profile_filters_na_alias_and_query_fields(self):
        profile = _profile_from_dict(
            {
                "metric_id": "CG-AA-governance",
                "metric_code": "CG-AA-governance",
                "metric_name": "Description of governance approach",
                "unit": "n/a",
                "aliases": ["n/a", "Not Applicable", "NA disclosure process"],
                "anchor_terms": ["n/a", "governance"],
                "bm25_terms": ["N/A", "governance approach"],
                "dense_query": "n/a",
                "dense_queries": ["n/a", "NA disclosure process"],
                "negative_anchor_terms": ["n/a", "unrelated"],
                "extraction_hints": {
                    "expected_units": ["n/a", "not applicable"],
                },
            }
        )

        self.assertNotIn("n/a", {alias.casefold() for alias in profile.aliases})
        self.assertNotIn("not applicable", {alias.casefold() for alias in profile.aliases})
        self.assertNotIn("n/a", {term.casefold() for term in profile.anchor_terms})
        self.assertNotIn("n/a", {term.casefold() for term in profile.bm25_terms})
        self.assertNotIn("n/a", {term.casefold() for term in profile.dense_queries})
        self.assertNotIn("n/a", {term.casefold() for term in profile.negative_anchor_terms})
        self.assertNotIn("n/a", profile.dense_query.casefold())
        self.assertIn("na disclosure process", {term.casefold() for term in profile.aliases})

    def test_keyword_exact_alias_does_not_recall_literal_na_placeholder(self):
        """Exercise the production exact-alias channel, including expansion terms."""
        metric = _narrative_metric_without_numbers()
        expansion = SemanticExpansion(
            metric_id=metric.metric_id,
            semantic_description="n/a",
            expanded_keywords=["n/a", "NA disclosure process"],
        )
        with patch(
            "esg_encoding.retrieval.metric_profile.find_metric_profile",
            return_value=None,
        ):
            profile = build_metric_retrieval_profile(metric, expansion)

        unrelated_segment = TextSegment(
            segment_id="unrelated-na",
            content="Unrelated metric status: N/A",
            page_number=4,
            position_y=100.0,
            segment_type="body_text",
        )
        unrelated_report = ReportContent(
            document_id="sasb-report",
            document_content=DocumentContent(
                document_id="sasb-report",
                file_path="sasb-report.pdf",
                segments=[unrelated_segment],
                markdown_content="",
            ),
        )
        retriever = KeywordRetriever(
            ProcessingConfig(use_metric_retrieval_corpus=False)
        )

        self.assertNotIn("n/a", {alias.casefold() for alias in profile.aliases})
        self.assertEqual(
            retriever.search_exact_alias(unrelated_report, metric, profile), []
        )

        # Do not over-filter a legitimate phrase that only contains the letters
        # "NA"; it remains available to exact-alias retrieval.
        valid_segment = unrelated_segment.model_copy(
            update={
                "segment_id": "valid-na-phrase",
                "content": "The NA disclosure process is documented.",
            }
        )
        valid_report = unrelated_report.model_copy(
            update={
                "document_id": "sasb-report-valid",
                "document_content": unrelated_report.document_content.model_copy(
                    update={
                        "document_id": "sasb-report-valid",
                        "segments": [valid_segment],
                    }
                ),
            }
        )
        results = retriever.search_exact_alias(valid_report, metric, profile)
        self.assertEqual([item.segment_id for item in results], ["valid-na-phrase"])

    def test_dual_channel_uses_shared_classification_when_hint_is_absent(self):
        metric = _narrative_metric_without_numbers()
        with patch(
            "esg_encoding.retrieval.metric_profile.find_metric_profile",
            return_value=None,
        ):
            profile = build_metric_retrieval_profile(metric)
        segment = TextSegment(
            segment_id="policy",
            content=(
                "Our description of governance approach to data security risks "
                "covers committee oversight and annual review."
            ),
            page_number=8,
            position_y=100.0,
            segment_type="body_text",
        )
        report = ReportContent(
            document_id="sasb-report",
            document_content=DocumentContent(
                document_id="sasb-report",
                file_path="sasb-report.pdf",
                segments=[segment],
                markdown_content="",
            ),
        )
        result = RetrievalResult(
            segment_id=segment.segment_id,
            content=segment.content,
            page_number=segment.page_number,
            score=0.8,
            retrieval_type="exact_alias",
            matched_keywords=["governance approach"],
            metric_id=metric.metric_id,
        )
        retriever = object.__new__(DualChannelRetriever)

        with patch(
            "esg_encoding.retrieval.dual_channel._is_quantitative_metric",
            return_value=False,
        ) as classify:
            qualified = retriever._qualified_metric_evidence_results(
                report,
                metric,
                profile,
                [result],
            )

        classify.assert_called_once_with(metric)
        self.assertEqual([item.segment_id for item in qualified], ["policy"])

    def test_dual_channel_explicit_numeric_hint_has_priority(self):
        metric = _narrative_metric_without_numbers()
        with patch(
            "esg_encoding.retrieval.metric_profile.find_metric_profile",
            return_value=None,
        ):
            fallback = build_metric_retrieval_profile(metric)
        profile = replace(
            fallback,
            evidence_hints={"requires_numeric_value": True},
        )
        segment = TextSegment(
            segment_id="narrative-only",
            content=metric.metric_name,
            page_number=9,
            position_y=100.0,
            segment_type="body_text",
        )
        report = ReportContent(
            document_id="sasb-report",
            document_content=DocumentContent(
                document_id="sasb-report",
                file_path="sasb-report.pdf",
                segments=[segment],
                markdown_content="",
            ),
        )
        result = RetrievalResult(
            segment_id=segment.segment_id,
            content=segment.content,
            page_number=segment.page_number,
            score=0.8,
            retrieval_type="exact_alias",
            metric_id=metric.metric_id,
        )
        retriever = object.__new__(DualChannelRetriever)

        with patch(
            "esg_encoding.retrieval.dual_channel._is_quantitative_metric",
            side_effect=AssertionError("explicit hint must bypass classification"),
        ):
            qualified = retriever._qualified_metric_evidence_results(
                report,
                metric,
                profile,
                [result],
            )

        self.assertEqual(qualified, [])


if __name__ == "__main__":
    unittest.main()

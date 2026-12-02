"""Lightweight metric-kind and framework-unit normalization helpers."""

from __future__ import annotations

import re
from typing import Any


_EMPTY_METRIC_UNIT_KEYS = {
    "",
    "na",
    "nan",
    "nil",
    "none",
    "null",
    "no unit",
    "not applicable",
    "not available",
    "not reported",
    "not specified",
    "unspecified",
    "unknown",
}


def _normalize_metric_unit(value: object) -> str:
    """Return an empty string for framework placeholders, otherwise the unit."""
    unit = re.sub(r"\s+", " ", str(value or "").replace("\u00a0", " ")).strip()
    if not unit:
        return ""
    if re.fullmatch(r"[-\u2010-\u2015\u2212]+", unit):
        return ""

    comparison_key = re.sub(r"[\s./_()\[\]-]+", " ", unit.casefold()).strip()
    comparison_key = re.sub(r"\s+", " ", comparison_key)
    if comparison_key in _EMPTY_METRIC_UNIT_KEYS or comparison_key == "n a":
        return ""
    return unit


def _is_quantitative_metric(metric: Any) -> bool:
    """Classify a metric without treating NA-like units as measurements."""
    category = str(getattr(metric, "sasb_category", "") or "").strip().lower()
    metric_type = str(getattr(metric, "sasb_type", "") or "").strip().lower()
    unit = _normalize_metric_unit(getattr(metric, "unit", None))
    return bool(unit) or category == "quantitative" or "quantitative" in metric_type


__all__ = ["_is_quantitative_metric", "_normalize_metric_unit"]

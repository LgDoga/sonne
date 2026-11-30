#!/usr/bin/env python3
"""Tests for normalized multi-format provenance/coverage reporting."""
from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("score_results.py")
spec = importlib.util.spec_from_file_location("score_results", SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(module)


class ScoreResultsTests(unittest.TestCase):
    def report(self, result: dict, root_extra: dict | None = None) -> Path:
        temp = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
        temp.close()
        payload = {"engine": "fixture", "results": [result]}
        payload.update(root_extra or {})
        Path(temp.name).write_text(json.dumps(payload), encoding="utf-8")
        self.addCleanup(Path(temp.name).unlink, missing_ok=True)
        return Path(temp.name)

    def test_legacy_success_is_unassessed_not_full(self):
        path = self.report({
            "file": "mixed.pdf", "status": "success",
            "required_text_found": 6, "required_text_count": 6,
        })
        normalized = module.normalize_report(path)["files"][0]
        self.assertEqual(normalized["coverage_status"], "unassessed")

    def test_pptx_slide_provenance_is_separate_from_pdf_pages(self):
        path = self.report({
            "file": "slides.pptx", "status": "parsed", "coverageStatus": "full",
            "locatorKind": "slide", "slideCount": 8, "expectedSlideCount": 8,
            "slideMarkerChecks": [
                {"expectedSlide": 1, "slideMatches": True},
                {"expectedSlide": 2, "slideMatches": True},
            ],
            "pageMarkerChecks": [],
        })
        normalized = module.normalize_report(path)["files"][0]
        self.assertEqual(normalized["coverage_status"], "full")
        self.assertEqual(normalized["slides"], 8)
        self.assertEqual(normalized["slide_markers_matching_expected_location"], 2)
        self.assertIsNone(normalized["page_markers_total"])

    def test_legacy_pptx_page_marker_field_is_not_misreported_as_pdf_pages(self):
        path = self.report({
            "file": "legacy-slides.pptx", "status": "parsed",
            "pageMarkerChecks": [{"expectedPage": 1, "pageMatches": False}],
            "pageMarkersMatchingExpectedLocation": 0,
            "pageMarkersTotal": 8,
            "pageCount": 8,
            "expectedPageCount": 8,
        })
        normalized = module.normalize_report(path)["files"][0]
        self.assertIsNone(normalized["page_markers_total"])
        self.assertIsNone(normalized["page_locator_coverage"])
        self.assertEqual(normalized["slides"], 8)
        self.assertEqual(normalized["expected_slides"], 8)
        self.assertIsNone(normalized["slide_markers_total"])

    def test_xlsx_sheet_and_cell_address_metrics_are_exposed(self):
        path = self.report({
            "file": "book.xlsx", "status": "parsed", "coverageStatus": "partial",
            "sheetNameChecks": [{"sheet": "Summary", "found": True}],
            "xlsxCellChecks": [{"sourceCellLocatorFound": False}],
            "coverageFailures": ["xlsx_cell_address_provenance_incomplete"],
        })
        normalized = module.normalize_report(path)["files"][0]
        self.assertEqual(normalized["sheet_names_found"], 1)
        self.assertEqual(normalized["sheet_names_total"], 1)
        self.assertEqual(normalized["xlsx_cell_locators_found"], 0)
        self.assertEqual(normalized["xlsx_cell_locators_total"], 1)
        self.assertEqual(normalized["coverage_status"], "partial")

    def test_summary_locator_counts_are_used_when_detail_arrays_are_absent(self):
        path = self.report({
            "file": "legacy.pptx", "status": "parsed",
            "pageMarkerChecks": [],
            "pageMarkersMatchingExpectedLocation": 0,
            "pageMarkersTotal": 0,
            "slideMarkerChecks": [],
            "slideMarkersMatchingExpectedLocation": 7,
            "slideMarkersTotal": 8,
            "sheetNameChecks": [],
            "sheetNamesFound": 3,
            "sheetNamesTotal": 4,
        })
        files = module.normalize_report(path)["files"][0]
        self.assertEqual(files["slide_markers_matching_expected_location"], 7)
        self.assertEqual(files["slide_markers_total"], 8)
        self.assertEqual(files["sheet_names_found"], 3)
        self.assertEqual(files["sheet_names_total"], 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)

#!/usr/bin/env python3
"""Unit tests for strict Docling coverage scoring; no parser deps required."""
from __future__ import annotations

import unittest

from coverage_gates import evaluate_docling_coverage


def run(truth, **overrides):
    args = {
        "conversion_status": "success",
        "page_count": truth.get("page_count") if truth.get("format") == "pdf" else None,
        "slide_count": truth.get("page_count") if truth.get("format") == "pptx" else None,
        "slide_marker_checks": [
            {"marker": marker, "slide_matches": True}
            for marker in truth.get("page_markers", [])
        ],
        "marker_checks": [{"marker": marker, "found": True} for marker in truth.get("required_text", [])],
        "page_marker_checks": [
            {"marker": marker, "page_matches": True}
            for marker in truth.get("page_markers", [])
        ] if truth.get("format") == "pdf" else [],
        "picture_count": truth.get("expected_images", 0),
        "asset_files": [
            {"path": f"image-{index}.png", "size_bytes": 10}
            for index in range(truth.get("expected_images", 0))
        ],
        "image_ocr_audit": {
            "status": "completed" if truth.get("embedded_image_markers") else "not-applicable",
            "markers_found": len(truth.get("embedded_image_markers", [])),
            "markers_expected": len(truth.get("embedded_image_markers", [])),
        },
        "formula_marker_checks": [
            {"marker": marker, "found": True}
            for marker in truth.get("formula_text", [])
        ],
        "table_audit": {
            "status": "checked", "all_cells_found": True,
            "table_shape_matches": True, "expected_cells": 12, "cells_found": 12,
        },
        "xlsx_audit": None,
        "csv_audit": None,
        "base64_json_chars": 0,
        "base64_markdown_chars": 0,
    }
    args.update(overrides)
    return evaluate_docling_coverage(truth, **args)


class CoverageGateTests(unittest.TestCase):
    def test_parser_success_does_not_hide_missing_mixed_pdf_figure(self):
        truth = {
            "format": "pdf", "page_count": 6, "expected_images": 1,
            "required_text": ["m1", "m2"], "page_markers": ["p1", "p2"],
            "embedded_image_markers": ["image-label", "data-label"],
        }
        result = run(
            truth,
            picture_count=0,
            asset_files=[],
            image_ocr_audit={
                "status": "missing-assets", "markers_found": 0,
                "markers_expected": 2,
            },
        )
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("picture_items:") for item in result["failures"]))
        self.assertTrue(any(item.startswith("image_assets:") for item in result["failures"]))
        self.assertTrue(any(item.startswith("embedded_image_ocr:") for item in result["failures"]))

    def test_scanned_pdf_can_pass_when_ocr_and_page_provenance_are_complete(self):
        truth = {
            "format": "pdf", "page_count": 4, "expected_images": 0,
            "required_text": ["m1", "m2"], "page_markers": ["p1", "p2", "p3", "p4"],
        }
        result = run(truth, page_count=4)
        self.assertEqual(result["status"], "full")
        self.assertEqual(result["failures"], [])

    def test_pptx_coverage_uses_slide_count_and_slide_provenance(self):
        truth = {
            "format": "pptx", "page_count": 8, "expected_images": 0,
            "required_text": ["slide1"],
            "page_markers": [f"slide{i}" for i in range(1, 9)],
        }
        result = run(truth, page_count=None, slide_count=8)
        self.assertEqual(result["status"], "full")
        self.assertFalse(any(gate["name"] == "page_count" for gate in result["gates"]))
        self.assertTrue(any(gate["name"] == "slide_count" for gate in result["gates"]))
        self.assertTrue(any(gate["name"] == "slide_provenance" for gate in result["gates"]))

    def test_missing_docx_formula_forces_partial_coverage(self):
        truth = {
            "format": "docx", "required_text": ["title"],
            "expected_images": 0, "formula_text": ["F = m · a"],
            "table_cells": [["A", "B"]],
        }
        result = run(
            truth,
            formula_marker_checks=[{"marker": "F = m · a", "found": False}],
        )
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("formula_text:") for item in result["failures"]))

    def test_docx_images_require_extracted_assets_and_marker_ocr(self):
        truth = {
            "format": "docx", "required_text": ["title"],
            "expected_images": 2, "embedded_image_markers": ["image1", "image2"],
        }
        result = run(truth)
        self.assertEqual(result["status"], "full")

        missing = run(truth, asset_files=[{"path": "image-1.png"}])
        self.assertEqual(missing["status"], "partial")
        self.assertTrue(any(item.startswith("image_assets:") for item in missing["failures"]))

    def test_xlsx_uses_structural_sheet_and_cell_formula_audit(self):
        truth = {
            "format": "xlsx", "required_text": ["Summary", "Sales"],
            "sheets": ["Summary", "Sales"], "expected_images": 0,
            "formulas": [{"formula": "B2-C2", "forecast_cached_values": [10]}],
            "table_cells": [["Summary", "A1", "value"]],
        }
        audit = {
            "status": "read", "sheets": ["Summary", "Sales"], "sheet_names_match": True,
            "formula_checks": [{"formula_matches": True, "cached_value_matches": True}],
            "forecast_checks": [{"formula_matches": True, "cached_value_matches": True}],
            "cell_checks": [{"matches": True}],
        }
        checks = [{"marker": "Summary", "found": True}, {"marker": "Sales", "found": True}]
        result = run(truth, xlsx_audit=audit, marker_checks=checks)
        self.assertEqual(result["status"], "full")

        audit["cell_checks"][0]["matches"] = False
        result = run(truth, xlsx_audit=audit, marker_checks=checks)
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("xlsx_cells:") for item in result["failures"]))

        audit["cell_checks"][0]["matches"] = True
        audit["forecast_checks"] = []
        result = run(truth, xlsx_audit=audit, marker_checks=checks)
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("xlsx_forecast_formulas_and_cached_values:") for item in result["failures"]))


    def test_csv_requires_successful_audit_markers_and_exact_row_count(self):
        truth = {
            "format": "csv", "row_count": 121,
            "required_text": ["Хмельницький", "ґ, є, і, ї"],
        }
        audit = {
            "status": "read", "row_count_including_header": 121,
            "required_markers": [
                {"marker": marker, "found": True}
                for marker in truth["required_text"]
            ],
        }
        self.assertEqual(run(truth, csv_audit=audit)["status"], "full")

        mismatch = dict(audit, row_count_including_header=120)
        result = run(truth, csv_audit=mismatch)
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("csv_row_count:") for item in result["failures"]))

        missing = run(truth, csv_audit=None)
        self.assertEqual(missing["status"], "partial")
        self.assertTrue(any(item.startswith("csv_audit:") for item in missing["failures"]))

    def test_zero_byte_image_file_is_not_counted_as_extracted_asset(self):
        truth = {"format": "docx", "required_text": ["title"], "expected_images": 1}
        result = run(truth, asset_files=[{"path": "empty.png", "size_bytes": 0}])
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("image_assets:") for item in result["failures"]))

    def test_any_base64_image_payload_in_exports_fails_gate(self):
        truth = {"format": "pdf", "required_text": ["marker"], "expected_images": 0}
        result = run(truth, base64_json_chars=128)
        self.assertEqual(result["status"], "partial")
        self.assertTrue(any(item.startswith("no_base64_in_exports:") for item in result["failures"]))

    def test_parser_exception_is_failed_not_partial(self):
        truth = {"format": "pdf", "required_text": ["marker"]}
        result = run(truth, conversion_status="failure")
        self.assertEqual(result["status"], "failed")


if __name__ == "__main__":
    unittest.main(verbosity=2)

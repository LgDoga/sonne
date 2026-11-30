#!/usr/bin/env python3
"""Strict, ground-truth-driven completeness gates shared by parser benchmarks.

A parser's own ConversionStatus is deliberately not treated as proof of
content completeness. This module is pure Python so its decision logic can be
unit-tested without installing a parser engine.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}


def _all_true(checks: Any, key: str = "found") -> tuple[int, int, bool]:
    if not isinstance(checks, list):
        return 0, 0, True
    entries = [entry for entry in checks if isinstance(entry, dict)]
    passed = sum(1 for entry in entries if entry.get(key) is True)
    return passed, len(entries), passed == len(entries)


def count_image_assets(asset_files: Any) -> int:
    if not isinstance(asset_files, list):
        return 0
    count = 0
    for item in asset_files:
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "")
        size_bytes = item.get("size_bytes")
        if Path(path).suffix.lower() in IMAGE_SUFFIXES and isinstance(size_bytes, (int, float)) and size_bytes > 0:
            count += 1
    return count


def evaluate_docling_coverage(
    truth: dict[str, Any],
    *,
    conversion_status: str,
    page_count: int | None,
    slide_count: int | None,
    marker_checks: list[dict[str, Any]],
    page_marker_checks: list[dict[str, Any]],
    slide_marker_checks: list[dict[str, Any]],
    picture_count: int,
    asset_files: list[dict[str, Any]],
    image_ocr_audit: dict[str, Any],
    formula_marker_checks: list[dict[str, Any]],
    table_audit: dict[str, Any],
    xlsx_audit: dict[str, Any] | None,
    csv_audit: dict[str, Any] | None,
    base64_json_chars: int,
    base64_markdown_chars: int,
) -> dict[str, Any]:
    """Return {status, failures, gates}; status is full/partial/failed."""
    failures: list[str] = []
    gates: list[dict[str, Any]] = []
    raw_status = str(conversion_status).casefold().replace(" ", "_")
    conversion_ok = raw_status in {"success", "direct-text-read"}
    conversion_partial = raw_status == "partial_success"

    def gate(name: str, passed: bool, detail: str) -> None:
        gates.append({"name": name, "passed": bool(passed), "detail": detail})
        if not passed:
            failures.append(f"{name}: {detail}")

    if not conversion_ok:
        detail = "parser reported partial conversion" if conversion_partial else f"parser status={conversion_status}"
        gate("conversion", False, detail)
    else:
        gate("conversion", True, f"parser status={conversion_status}")

    # XLSX sheet names are structural metadata, not cell text. The dedicated
    # OOXML workbook audit is the truth source for these four fixture markers.
    if str(truth.get("format", "")).lower() == "xlsx":
        sheets = xlsx_audit.get("sheets", []) if isinstance(xlsx_audit, dict) else []
        expected_sheets = truth.get("sheets", [])
        sheet_ok = bool(
            isinstance(xlsx_audit, dict)
            and xlsx_audit.get("status") == "read"
            and xlsx_audit.get("sheet_names_match") is True
            and all(name in sheets for name in expected_sheets)
        )
        gate("sheet_names", sheet_ok, f"{len([name for name in expected_sheets if name in sheets])}/{len(expected_sheets)} expected sheet names")
    else:
        marker_found, marker_total, marker_ok = _all_true(marker_checks)
        gate("required_text", marker_ok, f"{marker_found}/{marker_total} exact markers")

    expected_pages = truth.get("page_count")
    document_format = str(truth.get("format", "")).lower()
    if expected_pages is not None:
        if document_format == "pptx":
            count_ok = slide_count == expected_pages
            gate("slide_count", count_ok, f"actual={slide_count}, expected={expected_pages}")
        elif document_format == "pdf":
            count_ok = page_count == expected_pages
            gate("page_count", count_ok, f"actual={page_count}, expected={expected_pages}")

    expected_page_markers = truth.get("page_markers", [])
    if expected_page_markers and document_format == "pdf":
        found, total, all_found = _all_true(page_marker_checks, "page_matches")
        gate("page_provenance", all_found and total == len(expected_page_markers), f"{found}/{len(expected_page_markers)} PDF page markers at expected pages")
    elif expected_page_markers and document_format == "pptx":
        found, total, all_found = _all_true(slide_marker_checks, "slide_matches")
        gate("slide_provenance", all_found and total == len(expected_page_markers), f"{found}/{len(expected_page_markers)} PPTX slide markers at expected slides")

    expected_images = truth.get("expected_images")
    if expected_images is not None:
        assets_found = count_image_assets(asset_files)
        # In this corpus expected_images counts embedded illustrations. Full-page
        # scanned PDF pages are page-raster inputs, not inline figure assets.
        scanned_pdf_pages = (
            str(truth.get("format", "")).lower() == "pdf"
            and expected_images == 0
            and bool(truth.get("scanned_pages"))
        )
        if scanned_pdf_pages:
            gate("picture_items", True, "full-page scan images are evaluated through page OCR, not inline-figure count")
            gate("image_assets", True, "full-page scan images are evaluated through page OCR, not inline-figure count")
        else:
            object_ok = picture_count == expected_images
            assets_ok = assets_found == expected_images
            gate("picture_items", object_ok, f"{picture_count}/{expected_images} expected picture items")
            gate("image_assets", assets_ok, f"{assets_found}/{expected_images} expected external image assets")

    expected_image_markers = truth.get("embedded_image_markers", [])
    if expected_image_markers:
        ocr_found = int(image_ocr_audit.get("markers_found", 0) or 0)
        ocr_total = int(image_ocr_audit.get("markers_expected", len(expected_image_markers)) or 0)
        ocr_status = str(image_ocr_audit.get("status", "unknown"))
        ocr_ok = ocr_status == "completed" and ocr_found == len(expected_image_markers) and ocr_total == len(expected_image_markers)
        gate("embedded_image_ocr", ocr_ok, f"{ocr_found}/{len(expected_image_markers)} markers; audit={ocr_status}")

    expected_formula_markers = truth.get("formula_text", [])
    if expected_formula_markers:
        found, total, all_found = _all_true(formula_marker_checks)
        gate("formula_text", all_found and total == len(expected_formula_markers), f"{found}/{len(expected_formula_markers)} formula markers")

    if str(truth.get("format", "")).lower() == "docx" and truth.get("table_cells"):
        table_ok = bool(
            isinstance(table_audit, dict)
            and table_audit.get("status") == "checked"
            and table_audit.get("all_cells_found") is True
            and table_audit.get("table_shape_matches") is True
        )
        gate(
            "docx_table",
            table_ok,
            f"{table_audit.get('cells_found', 0)}/{table_audit.get('expected_cells', 0)} cells; shape={table_audit.get('table_shape_matches')}",
        )

    if str(truth.get("format", "")).lower() == "xlsx":
        audit = xlsx_audit if isinstance(xlsx_audit, dict) else {}
        if audit.get("status") != "read":
            gate("xlsx_audit", False, f"status={audit.get('status', 'missing')}")
        else:
            formula_truth = truth.get("formulas", [])
            expected_formula_count = len(formula_truth) if isinstance(formula_truth, list) else 0
            forecast_expected = 0
            if isinstance(formula_truth, list):
                forecast_expected = max((
                    len(item.get("forecast_cached_values", []))
                    for item in formula_truth if isinstance(item, dict)
                ), default=0)
            expected_cells = len(truth.get("table_cells", []))
            for key, label, pass_key, expected_count in (
                ("formula_checks", "xlsx_formulas", "formula_matches", expected_formula_count),
                ("forecast_checks", "xlsx_forecast_formulas_and_cached_values", "formula_matches", forecast_expected),
                ("cell_checks", "xlsx_cells", "matches", expected_cells),
            ):
                checks = audit.get(key, [])
                entries = [entry for entry in checks if isinstance(entry, dict)] if isinstance(checks, list) else []
                if key in {"formula_checks", "forecast_checks"}:
                    passed = sum(
                        1 for entry in entries
                        if entry.get(pass_key) is True and entry.get("cached_value_matches") is True
                    )
                else:
                    passed = sum(1 for entry in entries if entry.get(pass_key) is True)
                gate(label, expected_count > 0 and len(entries) == expected_count and passed == expected_count,
                     f"{passed}/{expected_count} required checks (reported={len(entries)})")

    if str(truth.get("format", "")).lower() == "csv":
        audit = csv_audit if isinstance(csv_audit, dict) else {}
        csv_read = audit.get("status") == "read"
        gate("csv_audit", csv_read, f"status={audit.get('status', 'missing')}")
        expected_rows = truth.get("row_count")
        if expected_rows is not None:
            actual_rows = audit.get("row_count_including_header")
            gate("csv_row_count", actual_rows == expected_rows, f"actual={actual_rows}, expected={expected_rows}")
        checks = audit.get("required_markers", [])
        found, total, all_found = _all_true(checks)
        expected_markers = truth.get("required_text", [])
        gate(
            "csv_markers",
            all_found and total == len(expected_markers),
            f"{found}/{len(expected_markers)} CSV markers",
        )

    base64_total = int(base64_json_chars or 0) + int(base64_markdown_chars or 0)
    gate("no_base64_in_exports", base64_total == 0, f"{base64_total} Base64 image characters")

    if conversion_ok and not failures:
        coverage_status = "full"
    elif conversion_ok or conversion_partial:
        coverage_status = "partial"
    else:
        coverage_status = "failed"

    return {
        "status": coverage_status,
        "failures": failures,
        "gates": gates,
    }

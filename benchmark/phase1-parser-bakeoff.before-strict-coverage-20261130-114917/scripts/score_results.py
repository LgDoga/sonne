#!/usr/bin/env python3
"""Normalize and compare Sonne parser bake-off JSON reports."""
from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path
from typing import Any


def load_json(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"Report root is not an object: {path}")
    return value


def first(item: dict[str, Any], *names: str, default: Any = None) -> Any:
    for name in names:
        if name in item and item[name] is not None:
            return item[name]
    return default


def count_true(items: Any, *keys: str) -> tuple[int | None, int | None]:
    if not isinstance(items, list):
        return None, None
    valid = [entry for entry in items if isinstance(entry, dict)]
    if not valid:
        return 0, 0
    def passed(entry: dict[str, Any]) -> bool:
        for key in keys:
            if key in entry:
                return entry[key] is True
        return False
    return sum(1 for entry in valid if passed(entry)), len(valid)


def normalize_report(path: Path) -> dict[str, Any]:
    report = load_json(path)
    engine = str(report.get("engine", path.parent.name))
    files = []
    raw_results = report.get("results", [])
    if not isinstance(raw_results, list):
        raw_results = []

    for item in raw_results:
        if not isinstance(item, dict):
            continue
        file_name = str(first(item, "file", "filename", default="unknown"))
        status = str(item.get("status", "unknown"))

        marker_checks = first(item, "marker_checks", "markerChecks")
        found = first(item, "required_text_found", "requiredTextFound")
        total = first(item, "required_text_count", "requiredTextCount")
        if isinstance(marker_checks, list):
            total = len(marker_checks)
            found = sum(1 for check in marker_checks if isinstance(check, dict) and check.get("found") is True)
        found = int(found or 0)
        total = int(total or 0)

        page_checks = first(item, "page_marker_checks", "pageMarkerChecks", default=[])
        page_location_found, page_location_total = count_true(
            page_checks, "page_matches", "pageMatches"
        )
        if page_location_total is None:
            page_location_found = first(
                item, "page_markers_matching_expected_location", "pageMarkersMatchingExpectedLocation"
            )
            page_location_total = first(item, "page_markers_total", "pageMarkersTotal")

        table_info = first(item, "tables", default=[])
        table_info = table_info if isinstance(table_info, list) else []
        table_audit = first(item, "docx_table_audit", "docxTableAudit", default={})
        table_audit = table_audit if isinstance(table_audit, dict) else {}
        table_cell_checks = first(table_audit, "checks", default=[])
        table_cells_found, table_cells_total = count_true(table_cell_checks, "found")
        if table_cells_total is None:
            table_cells_found = first(table_audit, "cells_found", "cellsFound")
            table_cells_total = first(table_audit, "expected_cells", "expectedCells")

        formula_marker_checks = first(item, "formula_marker_checks", "formulaMarkerChecks", default=[])
        formula_markers_found, formula_markers_total = count_true(formula_marker_checks, "found")
        if formula_markers_total is None:
            formula_markers_found = first(item, "formula_markers_found", "formulaMarkersFound")
            formula_markers_total = first(item, "formula_markers_total", "formulaMarkersTotal")

        image_ocr = first(item, "image_ocr_audit", "imageOcrAudit")
        image_marker_checks = first(image_ocr, "checks", "marker_checks", "markerChecks", default=[]) if isinstance(image_ocr, dict) else []
        image_markers_found, image_markers_total = count_true(image_marker_checks, "found")
        if image_markers_total is None and isinstance(image_ocr, dict):
            image_markers_found = first(image_ocr, "markers_found", "markersFound")
            image_markers_total = first(image_ocr, "markers_expected", "markersExpected", "markers_total", "markersTotal")

        embedded_image_checks = first(item, "embedded_image_marker_checks", "embeddedImageMarkerChecks", default=[])
        embedded_image_markers_found, embedded_image_markers_total = count_true(embedded_image_checks, "found")
        if embedded_image_markers_total is None:
            embedded_image_markers_found = first(item, "embedded_image_markers_found", "embeddedImageMarkersFound")
            embedded_image_markers_total = first(item, "embedded_image_markers_total", "embeddedImageMarkersTotal")

        table_cell_checks_direct = first(item, "table_cell_checks", "tableCellChecks", default=[])
        table_cell_markers_found, table_cell_markers_total = count_true(table_cell_checks_direct, "found")
        if table_cell_markers_total is None:
            table_cell_markers_found = first(item, "table_cell_checks_passed", "tableCellChecksPassed")
            table_cell_markers_total = first(item, "table_cell_checks_total", "tableCellChecksTotal")

        xlsx = first(item, "xlsx_audit", "xlsxAudit", default={})
        xlsx = xlsx if isinstance(xlsx, dict) else {}
        formulas_ok = None
        formulas_total = None
        formula_groups = [
            xlsx.get("formula_checks", xlsx.get("formulaChecks", [])),
            xlsx.get("forecast_checks", xlsx.get("forecastChecks", [])),
            xlsx.get("cell_checks", xlsx.get("cellChecks", [])),
        ]
        all_checks = [
            check for group in formula_groups if isinstance(group, list)
            for check in group if isinstance(check, dict)
        ]
        if all_checks:
            formulas_total = len(all_checks)
            formulas_ok = sum(
                1 for check in all_checks
                if check.get("formula_matches", check.get("formulaMatches", check.get("matches", False))) is True
                and check.get("cached_value_matches", check.get("cachedValueMatches", True)) is True
            )

        if formulas_ok is None:
            raw_formula_checks = first(item, "formula_checks", "formulaChecks")
            if isinstance(raw_formula_checks, list):
                formulas_total = len(raw_formula_checks)
                formulas_ok = sum(
                    1 for check in raw_formula_checks
                    if isinstance(check, dict) and check.get("matches") is True
                )

        base64_chars = sum(int(first(item, name, default=0) or 0) for name in (
            "base64_image_characters_json", "base64_image_characters_markdown", "base64ImageCharacters"
        ))
        asset_files = first(item, "asset_files", "assetFiles", default=[])
        extracted_asset_count = first(item, "extracted_image_asset_count", "extractedImageAssetCount")
        if extracted_asset_count is None and isinstance(asset_files, list):
            extracted_asset_count = sum(
                1 for asset in asset_files if isinstance(asset, dict)
                and Path(str(first(asset, "path", default=""))).suffix.lower()
                in {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}
            )

        files.append({
            "file": file_name,
            "status": status,
            "markers_found": found,
            "markers_total": total,
            "marker_coverage": round(100 * found / total, 2) if total else None,
            "duration_ms": first(item, "duration_ms", "durationMs"),
            "peak_rss_mb": first(item, "peak_rss_mb_sampled", "peakRssMbSampled", "peak_rss_mb"),
            "pages": first(item, "page_count", "page_count_detected", "pageCount"),
            "expected_pages": first(item, "expected_page_count", "expectedPageCount"),
            "page_count_matches": first(item, "page_count_matches", "pageCountMatches"),
            "page_locator_coverage": (
                round(100 * int(page_location_found or 0) / int(page_location_total), 2)
                if page_location_total else None
            ),
            "page_markers_matching_expected_location": page_location_found,
            "page_markers_total": page_location_total,
            "tables": len(table_info) if table_info else first(item, "table_count", "tableNodeCount"),
            "table_cells": first(item, "table_cell_count", "tableCellNodeCount"),
            "docx_table_cells_found": table_cells_found,
            "docx_table_cells_total": table_cells_total,
            "table_cell_markers_found": table_cell_markers_found,
            "table_cell_markers_total": table_cell_markers_total,
            "docx_table_shape_matches": first(table_audit, "table_shape_matches", "tableShapeMatches"),
            "pictures": first(item, "picture_count", "imageNodeCount"),
            "expected_pictures": first(item, "expected_picture_count", "expectedImageCount"),
            "picture_count_matches": first(item, "picture_count_matches", "pictureCountMatches"),
            "extracted_image_assets": extracted_asset_count,
            "image_ocr_markers_found": image_markers_found,
            "image_ocr_markers_total": image_markers_total,
            "embedded_image_markers_found": embedded_image_markers_found,
            "embedded_image_markers_total": embedded_image_markers_total,
            "formulas": first(item, "formula_count", "formulaNodeCount"),
            "formula_markers_found": formula_markers_found,
            "formula_markers_total": formula_markers_total,
            "formula_and_cell_checks_passed": formulas_ok,
            "formula_and_cell_checks_total": formulas_total,
            "base64_chars": base64_chars,
            "direct_read": status == "direct-text-read",
            "error": first(item, "error", "errors"),
        })

    return {
        "engine": engine,
        "version": first(report, "engine_version", "packageVersion"),
        "ocr_mode": report.get("ocr_mode"),
        "source_report": str(path),
        "files": files,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare parser bake-off reports")
    parser.add_argument("reports", nargs="+", type=Path, help="OfficeParser, Docling or MinerU report JSON files")
    parser.add_argument("--output", type=Path, help="Optional output JSON path")
    args = parser.parse_args()

    normalized = []
    for path in args.reports:
        path = path.expanduser().resolve()
        if not path.is_file():
            raise SystemExit(f"Report not found: {path}")
        normalized.append(normalize_report(path))

    all_files = sorted({f["file"] for report in normalized for f in report["files"]})
    summary = {
        "schema_version": 1,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "reports": normalized,
        "comparison": {
            file_name: {
                report["engine"]: next((f for f in report["files"] if f["file"] == file_name), None)
                for report in normalized
            }
            for file_name in all_files
        },
        "interpretation": [
            "Marker coverage is exact ground-truth coverage, not a semantic accuracy score.",
            "A parser status of success does not prove all pages or structures were extracted.",
            "Compare page count, image count, tables, formula/cached-value checks and source locators alongside marker coverage.",
            "Do not compare cold timings unless model/process initialization conditions are equivalent.",
        ],
    }

    if args.output:
        output = args.output.expanduser().resolve()
    else:
        first = args.reports[0].expanduser().resolve()
        results_dir = next((parent for parent in first.parents if parent.name == "results"), None)
        corpus = results_dir.parent if results_dir is not None else first.parent
        output = corpus / "results" / "score-summary.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print("PARSER BAKE-OFF COMPARISON")
    print(f"Output: {output}")
    for file_name in all_files:
        print(f"\n{file_name}")
        for report in normalized:
            item = next((f for f in report["files"] if f["file"] == file_name), None)
            if not item:
                continue
            coverage = "n/a" if item["marker_coverage"] is None else f"{item['markers_found']}/{item['markers_total']} ({item['marker_coverage']}%)"
            page_coverage = "n/a" if item["page_markers_total"] is None else (
                f"{item['page_markers_matching_expected_location']}/"
                f"{item['page_markers_total']}"
            )
            formula_coverage = "n/a" if item["formula_markers_total"] is None else (
                f"{item['formula_markers_found']}/{item['formula_markers_total']}"
            )
            image_coverage = "n/a" if item["embedded_image_markers_total"] is None else (
                f"{item['embedded_image_markers_found']}/{item['embedded_image_markers_total']}"
            )
            print(
                f"  {report['engine']} [{report['ocr_mode'] or 'default'}]: "
                f"status={item['status']}; markers={coverage}; page-loc={page_coverage}; "
                f"time={item['duration_ms']}ms; RSS={item['peak_rss_mb']}MB; "
                f"pages={item['pages']}/{item['expected_pages']}; tables={item['tables']}; "
                f"formulas={formula_coverage}; image-markers={image_coverage}; "
                f"assets={item['extracted_image_assets']}; base64={item['base64_chars']}"
            )
    print("\nMarker coverage is necessary but not sufficient; inspect the full report and artifacts.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

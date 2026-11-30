#!/usr/bin/env python3
"""Run a deterministic, local-only Docling parser benchmark over corpus v2.

The application source tree and Git history are never modified. Raw files stay
outside the repository in the external benchmark corpus.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import zipfile
from pathlib import Path
from typing import Any

from coverage_gates import count_image_assets, evaluate_docling_coverage

IMAGE_DATA_RE = re.compile(r"data:image/[A-Za-z0-9.+-]+;base64,([A-Za-z0-9+/=\r\n]+)")


def norm(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [jsonable(v) for v in value]
    if hasattr(value, "value"):
        return jsonable(value.value)
    if hasattr(value, "model_dump"):
        try:
            return jsonable(value.model_dump(mode="json"))
        except Exception:
            pass
    return str(value)


class RssSampler:
    def __init__(self) -> None:
        self.peak = 0
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None
        try:
            import psutil  # type: ignore
            self.process = psutil.Process()
        except Exception:
            self.process = None

    def _sample(self) -> None:
        while not self.stop_event.is_set():
            try:
                self.peak = max(self.peak, int(self.process.memory_info().rss))
            except Exception:
                pass
            self.stop_event.wait(0.1)

    def __enter__(self) -> "RssSampler":
        if self.process is not None:
            self.thread = threading.Thread(target=self._sample, daemon=True)
            self.thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        self.stop_event.set()
        if self.thread:
            self.thread.join(timeout=1)


def process_info() -> dict[str, Any]:
    result: dict[str, Any] = {
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "machine": platform.machine(),
        "cpu_count": os.cpu_count(),
        "tesseract_path": shutil.which("tesseract"),
        "tesseract_languages": None,
        "torch_mps_available": None,
    }
    tess = shutil.which("tesseract")
    if tess:
        try:
            proc = subprocess.run([tess, "--list-langs"], capture_output=True, text=True, timeout=10)
            result["tesseract_languages"] = [
                line.strip() for line in proc.stdout.splitlines()[1:] if line.strip()
            ]
        except Exception as exc:
            result["tesseract_languages_error"] = str(exc)
    try:
        import torch  # type: ignore
        result["torch_version"] = torch.__version__
        result["torch_mps_available"] = bool(torch.backends.mps.is_available())
    except Exception as exc:
        result["torch_probe"] = f"unavailable: {exc}"
    return result


def create_converter(ocr_mode: str, timeout_seconds: int, threads: int):
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import (
        OcrAutoOptions,
        PdfPipelineOptions,
        TableFormerMode,
        TableStructureOptions,
        TesseractCliOcrOptions,
    )
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pipeline = PdfPipelineOptions()
    pipeline.do_ocr = ocr_mode != "off"
    pipeline.do_table_structure = True
    pipeline.table_structure_options = TableStructureOptions(mode=TableFormerMode.ACCURATE)
    pipeline.enable_remote_services = False
    pipeline.do_picture_description = False
    pipeline.do_picture_classification = False
    pipeline.do_chart_extraction = False
    pipeline.generate_page_images = False
    pipeline.generate_picture_images = True
    pipeline.use_embedded_picture_images = True
    pipeline.images_scale = 1.5
    pipeline.document_timeout = timeout_seconds

    # Avoid oversubscription and model/memory contention on a 24 GB Apple Silicon
    # host. The setting is only for the parser bake-off, not production policy.
    try:
        from docling.datamodel.accelerator_options import AcceleratorOptions
        pipeline.accelerator_options = AcceleratorOptions(num_threads=threads)
    except Exception:
        pass

    if ocr_mode == "auto":
        # Docling probes locally available OCR engines. It does not silently
        # select Tesseract; the report records installed engine/language state.
        pipeline.ocr_options = OcrAutoOptions(lang=["iso:uk-UA", "iso:en-US"])
    elif ocr_mode == "tesseract":
        pipeline.ocr_options = TesseractCliOcrOptions(lang=["ukr", "eng"])

    return DocumentConverter(
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline)}
    )


def item_details(document: Any) -> tuple[list[dict[str, Any]], str, dict[str, int]]:
    items: list[dict[str, Any]] = []
    text_parts: list[str] = []
    labels: dict[str, int] = {}
    try:
        iterator = document.iterate_items()
    except Exception:
        iterator = []

    for pair in iterator:
        try:
            item, level = pair
        except Exception:
            item, level = pair, None
        label_value = getattr(item, "label", None)
        label = str(getattr(label_value, "value", label_value or type(item).__name__))
        labels[label] = labels.get(label, 0) + 1
        text = getattr(item, "text", None)
        if isinstance(text, str) and text.strip():
            text_parts.append(text)
        prov = getattr(item, "prov", None) or []
        pages: list[int] = []
        boxes: list[Any] = []
        for p in prov:
            page_no = getattr(p, "page_no", None)
            if isinstance(page_no, int):
                pages.append(page_no)
            bbox = getattr(p, "bbox", None)
            if bbox is not None:
                boxes.append(jsonable(bbox))
        items.append({
            "label": label,
            "level": level,
            "pages": sorted(set(pages)),
            "text": text if isinstance(text, str) else None,
            "bbox": boxes[:4],
        })
    return items, "\n".join(text_parts), labels


def audit_xlsx(path: Path, truth: dict[str, Any]) -> dict[str, Any]:
    try:
        from openpyxl import load_workbook  # type: ignore
    except Exception as exc:
        return {"status": "openpyxl-unavailable", "error": str(exc)}

    wb_formula = wb_values = None
    try:
        wb_formula = load_workbook(path, data_only=False, read_only=False)
        wb_values = load_workbook(path, data_only=True, read_only=False)
        sheets = list(wb_formula.sheetnames)
        formula_cells: list[dict[str, Any]] = []
        cell_values: dict[str, dict[str, Any]] = {}
        for ws in wb_formula.worksheets:
            value_ws = wb_values[ws.title]
            sheet_cells: dict[str, Any] = {}
            for row in ws.iter_rows():
                for cell in row:
                    actual_value = value_ws[cell.coordinate].value
                    if cell.value is not None:
                        sheet_cells[cell.coordinate] = {
                            "formula_or_value": cell.value,
                            "cached_value": actual_value,
                        }
                    if isinstance(cell.value, str) and cell.value.startswith("="):
                        formula_cells.append({
                            "sheet": ws.title,
                            "cell": cell.coordinate,
                            "formula": cell.value,
                            "cached_value": actual_value,
                        })
            cell_values[ws.title] = sheet_cells

        expected = truth.get("formulas", [])
        checks: list[dict[str, Any]] = []
        for expected_formula in expected:
            if not isinstance(expected_formula, dict):
                continue
            location = str(expected_formula.get("cell", ""))
            if "!" not in location:
                checks.append({
                    "cell": location,
                    "formula_matches": False,
                    "cached_value_matches": False,
                    "error": "formula ground truth must include Sheet!Cell locator",
                })
                continue
            sheet, address = location.rsplit("!", 1)
            target_formula = "=" + str(expected_formula.get("formula", "")).lstrip("=")
            formula_item = next((x for x in formula_cells if x["sheet"] == sheet and x["cell"] == address), None)
            checks.append({
                "sheet": sheet,
                "cell": address,
                "expected_formula": target_formula,
                "actual_formula": formula_item["formula"] if formula_item else None,
                "expected_cached_value": expected_formula.get("cached_value"),
                "actual_cached_value": formula_item["cached_value"] if formula_item else None,
                "formula_matches": bool(formula_item and formula_item["formula"] == target_formula),
                "cached_value_matches": bool(formula_item and str(formula_item["cached_value"]) == str(expected_formula.get("cached_value"))),
            })

        forecast_checks = []
        forecast_pattern = str(expected[0].get("forecast_formula_pattern", "")) if expected and isinstance(expected[0], dict) else ""
        forecast_match = re.fullmatch(r"([A-Z]+)(\d+):([A-Z]+)(\d+)\s*=\s*([A-Z]+)\(row\)-([A-Z]+)\(row\)", forecast_pattern, re.IGNORECASE)
        forecast_values = expected[0].get("forecast_cached_values", []) if expected and isinstance(expected[0], dict) else []
        if forecast_match and isinstance(forecast_values, list):
            start_col, start_row, end_col, end_row, minuend_col, subtrahend_col = forecast_match.groups()
            first_row, last_row = int(start_row), int(end_row)
            if first_row > last_row or len(forecast_values) != last_row - first_row + 1:
                forecast_checks.append({
                    "formula_matches": False,
                    "cached_value_matches": False,
                    "error": "forecast formula range and expected cached-value count disagree",
                })
            else:
                forecast_sheet = "Forecast"
                if forecast_sheet in wb_formula.sheetnames:
                    ws_f, ws_v = wb_formula[forecast_sheet], wb_values[forecast_sheet]
                    for row, expected_value in zip(range(first_row, last_row + 1), forecast_values):
                        address = f"{start_col}{row}"
                        formula = ws_f[address].value
                        cached = ws_v[address].value
                        expected_formula = f"={minuend_col}{row}-{subtrahend_col}{row}"
                        forecast_checks.append({
                            "sheet": forecast_sheet,
                            "cell": address,
                            "formula": formula,
                            "cached_value": cached,
                            "expected_formula": expected_formula,
                            "expected_cached_value": expected_value,
                            "formula_matches": formula == expected_formula,
                            "cached_value_matches": str(cached) == str(expected_value),
                        })
        elif forecast_pattern or forecast_values:
            forecast_checks.append({
                "formula_matches": False,
                "cached_value_matches": False,
                "error": "forecast_formula_pattern is malformed or missing",
            })

        cell_checks = []
        for sheet, address, expected_value in truth.get("table_cells", []):
            actual = cell_values.get(sheet, {}).get(address)
            observed = actual.get("formula_or_value") if actual else None
            cached = actual.get("cached_value") if actual else None
            if observed is None and cached is not None:
                observed = cached
            cell_checks.append({
                "sheet": sheet, "cell": address, "expected": expected_value,
                "actual": observed, "cached_value": cached,
                "matches": str(observed) == str(expected_value) or str(cached) == str(expected_value),
            })

        merged_ranges = {
            ws.title: [str(rng) for rng in ws.merged_cells.ranges]
            for ws in wb_formula.worksheets
        }
        return {
            "status": "read",
            "sheets": sheets,
            "sheet_count": len(sheets),
            "sheet_names_match": sheets == truth.get("sheets", sheets),
            "formula_cells": formula_cells,
            "formula_count": len(formula_cells),
            "formula_checks": checks,
            "forecast_checks": forecast_checks,
            "forecast_checks_passed": sum(1 for x in forecast_checks if x["formula_matches"] and x["cached_value_matches"]),
            "cell_checks": cell_checks,
            "cell_checks_passed": sum(1 for x in cell_checks if x["matches"]),
            "merged_ranges": merged_ranges,
        }
    except Exception as exc:
        return {"status": "error", "error": f"{type(exc).__name__}: {exc}"}
    finally:
        if wb_formula is not None:
            wb_formula.close()
        if wb_values is not None:
            wb_values.close()


def audit_csv(path: Path, truth: dict[str, Any]) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.reader(handle))
        flat = [cell for row in rows for cell in row]
        normalized = norm(" ".join(flat))
        markers = truth.get("required_text", [])
        return {
            "status": "read",
            "row_count_including_header": len(rows),
            "data_row_count": max(0, len(rows) - 1),
            "column_count": len(rows[0]) if rows else 0,
            "required_markers": [
                {"marker": marker, "found": norm(marker) in normalized}
                for marker in markers
            ],
        }
    except Exception as exc:
        return {"status": "error", "error": f"{type(exc).__name__}: {exc}"}


def table_details(document: Any) -> list[dict[str, Any]]:
    details: list[dict[str, Any]] = []
    for index, table in enumerate(getattr(document, "tables", []) or [], 1):
        data = getattr(table, "data", None)
        cells = getattr(data, "table_cells", None) or []
        cell_texts = []
        for cell in cells:
            value = getattr(cell, "text", None)
            if isinstance(value, str):
                cell_texts.append(value)
        num_rows = getattr(data, "num_rows", None)
        num_cols = getattr(data, "num_cols", None)
        details.append({
            "index": index,
            "rows": num_rows,
            "columns": num_cols,
            "cell_count": len(cells),
            "cell_texts": cell_texts,
            "cell_spans": [
                {
                    "row_span": getattr(cell, "row_span", None),
                    "col_span": getattr(cell, "col_span", None),
                    "row": getattr(cell, "start_row_offset_idx", None),
                    "column": getattr(cell, "start_col_offset_idx", None),
                }
                for cell in cells
            ],
        })
    return details


def audit_docx_table_truth(tables: list[dict[str, Any]], truth: dict[str, Any]) -> dict[str, Any]:
    expected_rows = truth.get("table_cells", [])
    if not expected_rows or not isinstance(expected_rows[0], list):
        return {"status": "not-applicable", "expected_cells": 0, "cells_found": 0, "checks": []}

    expected_cells = [str(value) for row in expected_rows for value in row]
    actual_cells = [
        norm(str(value))
        for table in tables
        for value in table.get("cell_texts", [])
    ]
    checks = [{"expected": value, "found": norm(value) in actual_cells} for value in expected_cells]
    expected_row_count = len(expected_rows)
    expected_column_count = max((len(row) for row in expected_rows if isinstance(row, list)), default=0)
    shape_matches = any(
        int(table.get("rows") or 0) == expected_row_count
        and int(table.get("columns") or 0) == expected_column_count
        for table in tables
    )
    return {
        "status": "checked",
        "expected_rows": expected_row_count,
        "expected_columns": expected_column_count,
        "expected_cells": len(expected_cells),
        "cells_found": sum(1 for item in checks if item["found"]),
        "all_cells_found": all(item["found"] for item in checks),
        "table_shape_matches": shape_matches,
        "checks": checks,
    }


def audit_nested_archive(path: Path, truth: dict[str, Any]) -> dict[str, Any]:
    expected = set(truth.get("archive_entries", []))
    try:
        with zipfile.ZipFile(path) as outer:
            names = set(outer.namelist())
            nested = {}
            for name in sorted(names):
                if name.lower().endswith(".zip"):
                    with zipfile.ZipFile(__import__("io").BytesIO(outer.read(name))) as inner:
                        nested[name] = sorted(inner.namelist())
            text_markers = []
            if "readme.txt" in names:
                try:
                    readme = outer.read("readme.txt").decode("utf-8-sig")
                    text_markers = [
                        {"marker": marker, "found": norm(marker) in norm(readme)}
                        for marker in truth.get("required_text", [])
                    ]
                except Exception as exc:
                    text_markers = [{"error": f"{type(exc).__name__}: {exc}"}]
            return {
                "status": "audited-separately-from-document-parser",
                "outer_entries": sorted(names),
                "expected_entries_found": sorted(expected & names),
                "expected_entries_missing": sorted(expected - names),
                "nested_entries": nested,
                "required_text_checks": text_markers,
            }
    except Exception as exc:
        return {"status": "error", "error": f"{type(exc).__name__}: {exc}"}


def audit_extracted_image_ocr(
    doc_out: Path,
    asset_files: list[dict[str, Any]],
    expected_markers: list[str],
    mode: str,
    timeout_seconds: int = 45,
) -> dict[str, Any]:
    if not expected_markers:
        return {"status": "not-applicable", "images_checked": 0, "checks": []}
    if mode == "off":
        return {"status": "disabled", "images_checked": 0, "checks": []}
    executable = shutil.which("tesseract")
    if not executable:
        return {"status": "tesseract-cli-not-installed", "images_checked": 0, "checks": []}

    image_paths = [
        doc_out / item["path"]
        for item in asset_files
        if Path(item.get("path", "")).suffix.lower() in {
            ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"
        }
    ]
    extracted_text: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for image_path in image_paths:
        try:
            proc = subprocess.run(
                [executable, str(image_path), "stdout", "-l", "ukr+eng", "--psm", "6"],
                capture_output=True, text=True, timeout=timeout_seconds, check=False,
            )
            if proc.returncode == 0:
                extracted_text.append({"path": str(image_path.relative_to(doc_out)), "text": proc.stdout})
            else:
                errors.append({
                    "path": str(image_path.relative_to(doc_out)),
                    "error": (proc.stderr or proc.stdout or f"Tesseract exit {proc.returncode}").strip()[-2000:],
                })
        except Exception as exc:
            errors.append({"path": str(image_path.relative_to(doc_out)), "error": f"{type(exc).__name__}: {exc}"})

    all_text = norm("\n".join(item["text"] for item in extracted_text))
    checks = [{"marker": marker, "found": norm(marker) in all_text} for marker in expected_markers]
    markers_found = sum(1 for item in checks if item["found"])
    if not image_paths:
        status = "missing-assets"
    elif errors and not extracted_text:
        status = "error"
    elif errors or markers_found != len(expected_markers):
        status = "partial"
    else:
        status = "completed"
    return {
        "status": status,
        "images_found": len(image_paths),
        "images_ocr_completed": len(extracted_text),
        "images_ocr_failed": len(errors),
        "markers_expected": len(expected_markers),
        "markers_found": sum(1 for item in checks if item["found"]),
        "checks": checks,
        "errors": errors,
    }


def extract_docling_items(document: Any) -> tuple[list[dict[str, Any]], str, dict[str, int]]:
    return item_details(document)


def main() -> int:
    parser = argparse.ArgumentParser(description="Sonne Docling local parser bake-off")
    parser.add_argument("--corpus", type=Path, default=Path("../sonne-benchmark-corpus-v2"))
    parser.add_argument("--ocr", choices=["auto", "tesseract", "off"], default="auto")
    parser.add_argument("--image-ocr", choices=["off", "tesseract"], default="off",
                        help="Optionally OCR extracted embedded image assets with the local Tesseract CLI")
    parser.add_argument("--file", action="append", help="Restrict to one or more exact corpus filenames")
    parser.add_argument("--timeout", type=int, default=240)
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()

    corpus = args.corpus.expanduser().resolve()
    ground_path = corpus / "ground-truth" / "corpus.json"
    source_dir = corpus / "source"
    if not ground_path.is_file() or not source_dir.is_dir():
        print(f"Corpus not found or incomplete: {corpus}", file=sys.stderr)
        return 2

    try:
        ground = json.loads(ground_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"Cannot read ground truth: {exc}", file=sys.stderr)
        return 2

    try:
        from docling_core.types.doc import ImageRefMode
        import docling
    except Exception as exc:
        print("Docling import failed. Install into the dedicated Python 3.12 venv.", file=sys.stderr)
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 3

    version = getattr(docling, "__version__", "unknown")
    output_root = corpus / "results" / f"docling-{args.ocr}"
    output_root.mkdir(parents=True, exist_ok=True)

    selected = []
    requested = set(args.file or [])
    for rec in ground.get("files", []):
        name = rec.get("file", "")
        if requested and name not in requested:
            continue
        # Archives belong to Sonne's archive subsystem, and .txt is handled by
        # a direct UTF-8 reader rather than Docling. Neither is a Docling test.
        if rec.get("format") == "archive":
            selected.append(rec)
        elif Path(name).suffix.lower() == ".txt":
            selected.append(rec)
        else:
            selected.append(rec)

    try:
        converter = create_converter(args.ocr, args.timeout, max(1, args.threads))
    except Exception as exc:
        print(f"Cannot initialize Docling: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 4

    results: list[dict[str, Any]] = []
    for index, rec in enumerate(selected, 1):
        name = rec["file"]
        source = source_dir / name
        print(f"[{index}/{len(selected)}] {name}", flush=True)
        if not source.is_file():
            results.append({"file": name, "status": "missing-source"})
            continue
        if rec.get("format") == "archive":
            archive_audit = audit_nested_archive(source, rec)
            archive_ok = (
                archive_audit.get("status") == "audited-separately-from-document-parser"
                and not archive_audit.get("expected_entries_missing")
                and all(item.get("found") is True for item in archive_audit.get("required_text_checks", []))
            )
            results.append({
                "file": name,
                "status": "not-parsed-by-docling",
                "coverage_status": "full" if archive_ok else "partial",
                "coverage_failures": [] if archive_ok else ["archive_integrity_or_marker_audit_incomplete"],
                "archive_audit": archive_audit,
            })
            continue

        doc_out = output_root / Path(name).stem
        doc_out.mkdir(parents=True, exist_ok=True)
        started = time.perf_counter()
        with RssSampler() as sampler:
            try:
                # Plain TXT is a direct text format in the current Sonne
                # pipeline; preserve that control path instead of forcing it
                # through a parser that does not list .txt as an input format.
                if Path(name).suffix.lower() == ".txt":
                    extracted_text = source.read_text(encoding="utf-8-sig")
                    markdown_path = doc_out / "document.md"
                    markdown_path.write_text(extracted_text, encoding="utf-8")
                    json_path = None
                    status = "direct-text-read"
                    pages = None
                    item_list: list[dict[str, Any]] = []
                    labels: dict[str, int] = {}
                    item_text = extracted_text
                    table_count = picture_count = formula_count = 0
                    table_info: list[dict[str, Any]] = []
                    result_errors: list[Any] = []
                else:
                    result = converter.convert(str(source), raises_on_error=False)
                    status_value = getattr(result.status, "value", str(result.status))
                    status = str(status_value)
                    result_errors = [jsonable(e) for e in (getattr(result, "errors", None) or [])]
                    doc = result.document
                    if doc is None:
                        results.append({
                            "file": name,
                            "format": rec.get("format"),
                            "status": status,
                            "duration_ms": round((time.perf_counter() - started) * 1000),
                            "errors": result_errors,
                        })
                        continue
                    json_path = doc_out / "document.json"
                    markdown_path = doc_out / "document.md"
                    doc.save_as_json(json_path, image_mode=ImageRefMode.REFERENCED)
                    doc.save_as_markdown(markdown_path, image_mode=ImageRefMode.PLACEHOLDER)
                    item_list, item_text, labels = extract_docling_items(doc)
                    pages_obj = getattr(doc, "pages", None)
                    pages = len(pages_obj) if pages_obj is not None else None
                    table_info = table_details(doc)
                    table_count = len(table_info)
                    picture_count = len(getattr(doc, "pictures", []) or [])
                    formula_count = sum(v for k, v in labels.items() if "formula" in k.casefold())

                markdown = markdown_path.read_text(encoding="utf-8", errors="replace")
                plain = item_text + "\n" + markdown
                normalized = norm(plain)
                if Path(name).suffix.lower() == ".xlsx":
                    xlsx_audit = audit_xlsx(source, rec)
                else:
                    xlsx_audit = None
                required = rec.get("required_text", [])
                marker_checks = []
                for marker in required:
                    found = norm(marker) in normalized
                    marker_source = "document_text"
                    if rec.get("format") == "xlsx" and marker in rec.get("sheets", []):
                        observed_sheets = xlsx_audit.get("sheets", []) if isinstance(xlsx_audit, dict) else []
                        found = marker in observed_sheets
                        marker_source = "xlsx_sheet_name_audit"
                    locations = []
                    for item in item_list:
                        text = item.get("text") or ""
                        if marker and norm(marker) in norm(text):
                            locations.extend(item.get("pages", []))
                    marker_checks.append({
                        "marker": marker,
                        "found": found,
                        "source": marker_source,
                        "page_numbers": sorted(set(locations)) if rec.get("format") == "pdf" else [],
                        "slide_numbers": sorted(set(locations)) if rec.get("format") == "pptx" else [],
                    })

                page_marker_checks = []
                slide_marker_checks = []
                for expected_locator, marker in enumerate(rec.get("page_markers", []), 1):
                    match = next((item for item in marker_checks if item["marker"] == marker), None)
                    if rec.get("format") == "pptx":
                        observed_slides = match["slide_numbers"] if match else []
                        slide_marker_checks.append({
                            "expected_slide": expected_locator,
                            "marker": marker,
                            "found": bool(match and match["found"]),
                            "observed_slides": observed_slides,
                            "slide_matches": expected_locator in observed_slides,
                        })
                    elif rec.get("format") == "pdf":
                        observed_pages = match["page_numbers"] if match else []
                        page_marker_checks.append({
                            "expected_page": expected_locator,
                            "marker": marker,
                            "found": bool(match and match["found"]),
                            "observed_pages": observed_pages,
                            "page_matches": expected_locator in observed_pages,
                        })

                if rec.get("format") == "docx":
                    table_audit = audit_docx_table_truth(table_info, rec)
                else:
                    table_audit = {"status": "not-applicable", "expected_cells": 0, "cells_found": 0, "checks": []}
                formula_markers = rec.get("formula_text", [])
                formula_marker_checks = [
                    {"marker": marker, "found": norm(marker) in normalized}
                    for marker in formula_markers
                ]
                if Path(name).suffix.lower() == ".csv":
                    csv_audit = audit_csv(source, rec)
                else:
                    csv_audit = None

                json_text = json_path.read_text(encoding="utf-8", errors="replace") if json_path else ""
                b64_json = sum(len(m.group(1).replace("\n", "").replace("\r", "")) for m in IMAGE_DATA_RE.finditer(json_text))
                b64_md = sum(len(m.group(1).replace("\n", "").replace("\r", "")) for m in IMAGE_DATA_RE.finditer(markdown))
                asset_files = [
                    {"path": str(p.relative_to(doc_out)), "size_bytes": p.stat().st_size}
                    for p in sorted(doc_out.rglob("*"))
                    if p.is_file() and p not in {json_path, markdown_path}
                ]
                image_ocr_audit = audit_extracted_image_ocr(
                    doc_out, asset_files, rec.get("embedded_image_markers", []),
                    args.image_ocr,
                )
                image_asset_count = count_image_assets(asset_files)
                pdf_page_count = pages if rec.get("format") == "pdf" else None
                pptx_slide_count = pages if rec.get("format") == "pptx" else None
                coverage = evaluate_docling_coverage(
                    rec,
                    conversion_status=status,
                    page_count=pdf_page_count,
                    slide_count=pptx_slide_count,
                    marker_checks=marker_checks,
                    page_marker_checks=page_marker_checks,
                    slide_marker_checks=slide_marker_checks,
                    picture_count=picture_count,
                    asset_files=asset_files,
                    image_ocr_audit=image_ocr_audit,
                    formula_marker_checks=formula_marker_checks,
                    table_audit=table_audit,
                    xlsx_audit=xlsx_audit,
                    csv_audit=csv_audit,
                    base64_json_chars=b64_json,
                    base64_markdown_chars=b64_md,
                )
                full_success = coverage["status"] == "full"
                partial_success = coverage["status"] == "partial"
                results.append({
                    "file": name,
                    "format": rec.get("format"),
                    "status": status,
                    "conversion_success": status.casefold().replace(" ", "_") in {"success", "direct-text-read"},
                    "coverage_status": coverage["status"],
                    "coverage_failures": coverage["failures"],
                    "coverage_gates": coverage["gates"],
                    "full_success_status": full_success,
                    "partial_success_status": partial_success,
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                    "peak_rss_mb_sampled": round(sampler.peak / (1024 * 1024), 1) if sampler.peak else None,
                    "source_size_bytes": source.stat().st_size,
                    "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                    "page_count": pdf_page_count,
                    "expected_page_count": rec.get("page_count") if rec.get("format") == "pdf" else None,
                    "page_count_matches": pdf_page_count == rec.get("page_count") if rec.get("format") == "pdf" and rec.get("page_count") is not None and pdf_page_count is not None else None,
                    "slide_count": pptx_slide_count,
                    "expected_slide_count": rec.get("page_count") if rec.get("format") == "pptx" else None,
                    "slide_count_matches": pptx_slide_count == rec.get("page_count") if rec.get("format") == "pptx" and rec.get("page_count") is not None and pptx_slide_count is not None else None,
                    "text_item_count": sum(v for k, v in labels.items() if any(x in k.casefold() for x in ("text", "paragraph", "title", "heading", "list", "formula"))),
                    "item_label_counts": labels,
                    "table_count": table_count,
                    "tables": table_info,
                    "docx_table_audit": table_audit,
                    "picture_count": picture_count,
                    "expected_picture_count": rec.get("expected_images"),
                    "picture_count_matches": picture_count == rec.get("expected_images") if rec.get("expected_images") is not None else None,
                    "extracted_image_asset_count": image_asset_count,
                    "page_marker_checks": page_marker_checks,
                    "page_markers_matching_expected_location": sum(1 for item in page_marker_checks if item["page_matches"]),
                    "page_markers_total": len(page_marker_checks),
                    "slide_marker_checks": slide_marker_checks,
                    "slide_markers_matching_expected_location": sum(1 for item in slide_marker_checks if item["slide_matches"]),
                    "slide_markers_total": len(slide_marker_checks),
                    "image_ocr_audit": image_ocr_audit,
                    "formula_count": formula_count,
                    "formula_marker_checks": formula_marker_checks,
                    "formula_markers_found": sum(1 for item in formula_marker_checks if item["found"]),
                    "formula_markers_total": len(formula_marker_checks),
                    "required_text_count": len(required),
                    "required_text_found": sum(1 for c in marker_checks if c["found"]),
                    "required_text_missing": [c["marker"] for c in marker_checks if not c["found"]],
                    "marker_checks": marker_checks,
                    "base64_image_characters_json": b64_json,
                    "base64_image_characters_markdown": b64_md,
                    "asset_files": asset_files,
                    "json_path": str(json_path.relative_to(output_root)) if json_path else None,
                    "markdown_path": str(markdown_path.relative_to(output_root)),
                    "xlsx_audit": xlsx_audit,
                    "csv_audit": csv_audit,
                    "errors": result_errors,
                })
            except Exception as exc:
                results.append({
                    "file": name,
                    "format": rec.get("format"),
                    "status": "error",
                    "duration_ms": round((time.perf_counter() - started) * 1000),
                    "peak_rss_mb_sampled": round(sampler.peak / (1024 * 1024), 1) if sampler.peak else None,
                    "error": f"{type(exc).__name__}: {exc}",
                })

    try:
        from docling import __version__ as runtime_version
    except Exception:
        runtime_version = version
    report = {
        "schema_version": 1,
        "engine": "Docling",
        "engine_version": runtime_version,
        "ocr_mode": args.ocr,
        "image_ocr_mode": args.image_ocr,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "corpus_path": str(corpus),
        "corpus_schema_version": ground.get("schema_version"),
        "process_info": process_info(),
        "local_only": True,
        "remote_services_enabled": False,
        "picture_description_enabled": False,
        "chart_extraction_enabled": False,
        "total_files": len(results),
        "parsed_or_audited": sum(1 for r in results if r.get("status") not in {"error", "missing-source", "failure", "skipped"}),
        "full_success": sum(1 for r in results if r.get("coverage_status") == "full"),
        "partial_success": sum(1 for r in results if r.get("coverage_status") == "partial"),
        "coverage_failed": sum(1 for r in results if r.get("coverage_status") == "failed"),
        "failed": sum(1 for r in results if r.get("status") in {"error", "missing-source", "failure", "skipped"}),
        "required_text_total": sum(int(r.get("required_text_count", 0)) for r in results),
        "required_text_found": sum(int(r.get("required_text_found", 0)) for r in results),
        "total_base64_image_characters": sum(int(r.get("base64_image_characters_json", 0)) + int(r.get("base64_image_characters_markdown", 0)) for r in results),
        "results": results,
    }
    report_path = output_root / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("\n--- DOCLING BAKE-OFF COMPLETE ---")
    print(json.dumps({
        "engine_version": report["engine_version"],
        "ocr_mode": report["ocr_mode"],
        "files": report["total_files"],
        "required_markers": f"{report['required_text_found']}/{report['required_text_total']}",
        "base64_chars": report["total_base64_image_characters"],
        "report": str(report_path),
        "per_file": [{
            "file": r.get("file"), "status": r.get("status"),
            "coverage": r.get("coverage_status"),
            "coverage_failures": r.get("coverage_failures", []),
            "duration_ms": r.get("duration_ms"),
            "markers": f"{r.get('required_text_found', 0)}/{r.get('required_text_count', 0)}",
            "pages": r.get("page_count"), "slides": r.get("slide_count"),
            "pictures": r.get("picture_count"),
            "tables": r.get("table_count"),
            "page_markers": f"{r.get('page_markers_matching_expected_location', 0)}/{r.get('page_markers_total', 0)}",
            "slide_markers": f"{r.get('slide_markers_matching_expected_location', 0)}/{r.get('slide_markers_total', 0)}",
            "embedded_image_ocr": (r.get("image_ocr_audit") or {}).get("status"),
        } for r in results],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

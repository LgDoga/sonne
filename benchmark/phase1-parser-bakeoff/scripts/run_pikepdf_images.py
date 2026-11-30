#!/usr/bin/env python3
"""Inventory and extract PDF image XObjects with pikepdf.

This is a local-only benchmark helper. It intentionally reports raw PDF image
objects, not semantic figures: full-page scan images count as image objects too.
Page occurrence geometry is not inferred here; join it only with a separately
validated locator source (e.g. Native PDF bitmap boxes).
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import time
from pathlib import Path
from typing import Any


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract embedded PDF image XObjects locally with pikepdf")
    parser.add_argument("--pdf", required=True, type=Path, help="Source PDF")
    parser.add_argument("--output", required=True, type=Path, help="New output directory (must not already exist)")
    parser.add_argument("--allow-existing-empty", action="store_true", help="Allow an existing empty output directory")
    args = parser.parse_args()

    source = args.pdf.expanduser().resolve()
    output = args.output.expanduser().resolve()
    if not source.is_file():
        raise SystemExit(f"PDF not found: {source}")
    if output.exists():
        if not args.allow_existing_empty or not output.is_dir() or any(output.iterdir()):
            raise SystemExit(f"Output already exists and is not an allowed empty directory: {output}")
    else:
        output.mkdir(parents=True, exist_ok=False)

    try:
        import pikepdf
        from pikepdf import Pdf, PdfImage
    except Exception as exc:
        raise SystemExit(f"pikepdf import failed: {type(exc).__name__}: {exc}") from exc

    started = time.perf_counter()
    source_hash = sha256_file(source)
    references: list[dict[str, Any]] = []
    assets: dict[str, dict[str, Any]] = {}
    errors: list[dict[str, Any]] = []

    with Pdf.open(source) as pdf:
        page_count = len(pdf.pages)
        for page_no, page in enumerate(pdf.pages, start=1):
            try:
                # get_images(recursive=True) descends into nested Form XObjects.
                image_map = page.get_images(recursive=True)
            except Exception as exc:
                errors.append({"page": page_no, "stage": "enumerate", "error": f"{type(exc).__name__}: {exc}"})
                continue

            for resource_name, raw_image in image_map.items():
                try:
                    object_id = tuple(raw_image.objgen)
                    if len(object_id) != 2:
                        object_id = (0, 0)
                    if object_id != (0, 0):
                        asset_key = f"{object_id[0]}-{object_id[1]}"
                    else:
                        # Direct objects do not have a stable objgen; extract
                        # to a temporary key and merge by decoded pixel hash.
                        asset_key = f"direct-page-{page_no}-{len(references) + 1}"

                    if asset_key not in assets:
                        image = PdfImage(raw_image)
                        prefix = output / f"image-{asset_key}"
                        extracted = Path(image.extract_to(fileprefix=str(prefix))).resolve()
                        image_hash = sha256_file(extracted)
                        if object_id == (0, 0):
                            # Dedupe direct objects only after extraction by content hash.
                            existing = next((key for key, item in assets.items() if item.get("sha256") == image_hash), None)
                            if existing:
                                extracted.unlink(missing_ok=True)
                                asset_key = existing
                            else:
                                asset_key = f"sha256-{image_hash[:16]}"
                        if asset_key not in assets:
                            payload = extracted.read_bytes()
                            assets[asset_key] = {
                                "asset_key": asset_key,
                                "object_id": list(object_id),
                                "path": str(extracted),
                                "format": extracted.suffix.lower(),
                                "width": int(image.width),
                                "height": int(image.height),
                                "colorspace": str(image.colorspace),
                                "bits_per_component": int(image.bits_per_component),
                                "size_bytes": len(payload),
                                "sha256": image_hash,
                                "semantic_role": "unclassified_pdf_image_xobject",
                            }

                    references.append({
                        "page": page_no,
                        "resource": str(resource_name),
                        "object_id": list(object_id),
                        "asset_key": asset_key,
                        "asset": assets[asset_key]["path"],
                        "error": None,
                    })
                except Exception as exc:
                    errors.append({
                        "page": page_no,
                        "resource": str(resource_name),
                        "object_id": list(tuple(getattr(raw_image, "objgen", (0, 0)))),
                        "stage": "extract",
                        "error": f"{type(exc).__name__}: {exc}",
                    })
                    references.append({
                        "page": page_no,
                        "resource": str(resource_name),
                        "asset_key": None,
                        "asset": None,
                        "error": f"{type(exc).__name__}: {exc}",
                    })

    duration_ms = round((time.perf_counter() - started) * 1000)
    report = {
        "schema_version": 1,
        "engine": "pikepdf",
        "engine_version": pikepdf.__version__,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "source": str(source),
        "source_size_bytes": source.stat().st_size,
        "source_sha256": source_hash,
        "duration_ms": duration_ms,
        "page_count": page_count,
        "image_references": len(references),
        "unique_image_objects": len(assets),
        "extracted_assets": sum(1 for item in assets.values() if Path(item["path"]).is_file()),
        "assets": list(assets.values()),
        "references": references,
        "errors": errors,
        "scope_note": (
            "Counts image XObjects found on pages, including full-page scan images. "
            "This is not the same as the corpus expected_images illustration count. "
            "Inline images and vector graphics need separate coverage checks; "
            "resource enumeration does not by itself provide a visual bounding box."
        ),
    }
    report_path = output / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "engine": report["engine"],
        "version": report["engine_version"],
        "duration_ms": duration_ms,
        "pages": page_count,
        "image_references": len(references),
        "unique_image_objects": len(assets),
        "extracted_assets": report["extracted_assets"],
        "errors": len(errors),
        "report": str(report_path),
    }, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())

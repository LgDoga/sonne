#!/usr/bin/env python3
"""Optional local MinerU CLI challenger for the three PDF fixtures only.

This is deliberately separated from the Docling environment because MinerU
has a different dependency/model stack. The command must already be installed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any

BASE_CASES = {
    "01-digital-text.pdf": ("flash", "txt"),
    "02-scanned.pdf": ("standard", "ocr"),
    "03-mixed-content.pdf": ("standard", "ocr"),
}
IMAGE_DATA_RE = re.compile(r"data:image/[A-Za-z0-9.+-]+;base64,([A-Za-z0-9+/=\r\n]+)")


def norm(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def version() -> str:
    try:
        from importlib.metadata import version as get_version
        return get_version("mineru")
    except Exception:
        return "unknown"


def main() -> int:
    parser = argparse.ArgumentParser(description="Optional offline MinerU PDF bake-off")
    parser.add_argument("--corpus", type=Path, default=Path("../sonne-benchmark-corpus-v2"))
    parser.add_argument("--file", action="append", choices=sorted(BASE_CASES))
    parser.add_argument("--timeout", type=int, default=1800)
    parser.add_argument("--offline", action="store_true", help="Require cached model weights; disables Hugging Face model downloads")
    args = parser.parse_args()

    executable = shutil.which("mineru-kit")
    if not executable:
        print("mineru-kit not found. Activate the separate MinerU Python 3.12 venv first.", file=sys.stderr)
        return 2

    corpus = args.corpus.expanduser().resolve()
    ground_path = corpus / "ground-truth" / "corpus.json"
    if not ground_path.is_file():
        print(f"Corpus ground truth not found: {ground_path}", file=sys.stderr)
        return 2
    ground = json.loads(ground_path.read_text(encoding="utf-8"))
    by_name = {record["file"]: record for record in ground.get("files", [])}
    chosen = args.file or list(BASE_CASES)
    out_root = corpus / "results" / "mineru-pdf"
    out_root.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["MINERU_TELEMETRY_DISABLED"] = "1"
    if args.offline:
        env["HF_HUB_OFFLINE"] = "1"
        env["TRANSFORMERS_OFFLINE"] = "1"

    results: list[dict[str, Any]] = []
    for index, name in enumerate(chosen, 1):
        source = corpus / "source" / name
        if not source.is_file():
            results.append({"file": name, "status": "missing-source"})
            continue
        tier, ocr_mode = BASE_CASES[name]
        case_dir = out_root / Path(name).stem
        case_dir.mkdir(parents=True, exist_ok=True)
        markdown_path = case_dir / "document.md"
        log_path = case_dir / "mineru.log"
        command = [
            executable, "parse", str(source), "-o", str(markdown_path),
            "--tier", tier, "--ocr-mode", ocr_mode,
        ]
        print(f"[{index}/{len(chosen)}] MinerU {name} (tier={tier}, ocr={ocr_mode})", flush=True)
        started = time.perf_counter()
        try:
            proc = subprocess.run(
                command, cwd=case_dir, env=env, capture_output=True,
                text=True, timeout=args.timeout, check=False,
            )
            log_path.write_text(
                f"$ {' '.join(command)}\n\nSTDOUT:\n{proc.stdout}\n\nSTDERR:\n{proc.stderr}\n",
                encoding="utf-8",
            )
            output = markdown_path.read_text(encoding="utf-8", errors="replace") if markdown_path.is_file() else ""
            clean = IMAGE_DATA_RE.sub("[IMAGE_DATA_REMOVED]", output)
            normalized = norm(clean)
            truth = by_name.get(name, {})
            markers = truth.get("required_text", [])
            checks = [{"marker": marker, "found": norm(marker) in normalized} for marker in markers]
            elapsed = round((time.perf_counter() - started) * 1000)
            result_status = "parsed" if proc.returncode == 0 and markdown_path.is_file() else "error"
            assets = [
                {"path": str(p.relative_to(case_dir)), "size_bytes": p.stat().st_size}
                for p in sorted(case_dir.rglob("*"))
                if p.is_file() and p not in {markdown_path, log_path}
            ]
            results.append({
                "file": name,
                "status": result_status,
                "return_code": proc.returncode,
                "tier": tier,
                "ocr_mode": ocr_mode,
                "duration_ms": elapsed,
                "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "required_text_count": len(checks),
                "required_text_found": sum(1 for c in checks if c["found"]),
                "required_text_missing": [c["marker"] for c in checks if not c["found"]],
                "marker_checks": checks,
                "output_characters": len(output),
                "base64_image_characters": sum(len(m.group(1).replace("\n", "").replace("\r", "")) for m in IMAGE_DATA_RE.finditer(output)),
                "asset_files": assets,
                "markdown_path": str(markdown_path.relative_to(out_root)) if markdown_path.is_file() else None,
                "log_path": str(log_path.relative_to(out_root)),
            })
        except subprocess.TimeoutExpired as exc:
            log_path.write_text(f"TIMEOUT after {args.timeout}s\n{exc}", encoding="utf-8")
            results.append({"file": name, "status": "timeout", "timeout_seconds": args.timeout})
        except Exception as exc:
            results.append({"file": name, "status": "error", "error": f"{type(exc).__name__}: {exc}"})

    report = {
        "schema_version": 1,
        "engine": "MinerU",
        "engine_version": version(),
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "local_only": True,
        "telemetry_disabled": True,
        "offline_model_cache_required": args.offline,
        "results": results,
        "required_text_total": sum(int(r.get("required_text_count", 0)) for r in results),
        "required_text_found": sum(int(r.get("required_text_found", 0)) for r in results),
    }
    report_path = out_root / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("\n--- MINERU PDF BAKE-OFF COMPLETE ---")
    print(json.dumps({
        "version": report["engine_version"],
        "markers": f"{report['required_text_found']}/{report['required_text_total']}",
        "report": str(report_path),
        "files": [{"file": r.get("file"), "status": r.get("status"), "duration_ms": r.get("duration_ms"), "markers": f"{r.get('required_text_found', 0)}/{r.get('required_text_count', 0)}"} for r in results],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

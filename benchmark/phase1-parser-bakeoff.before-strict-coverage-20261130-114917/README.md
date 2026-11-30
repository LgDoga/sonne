# Sonne Phase 0/1 — Parser Bake-off toolkit

This toolkit follows the approved Sonne technical audit phases 0 and 1. It does **not** modify production files or Git history.

## Scope

- Reproducible synthetic corpus with exact ground truth.
- OfficeParser 8.9.0 browser baseline using the same local Tesseract.js resources already in Sonne.
- Docling structured parser candidate, with image assets exported as references rather than Base64.
- Optional isolated MinerU 4.x CLI challenger.
- Results saved beside the external corpus, not in the application database.

## 1. Generate corpus v2 on macOS

Run from the Sonne repository root:

```bash
python3 benchmark/phase1-parser-bakeoff/scripts/phase0_prepare_corpus_v2.py
```

The generator runs the repository's existing `generate_benchmark.py` from a temporary isolated working directory (so it cannot overwrite the user's older `../sonne-benchmark-corpus`), then upgrades the incomplete fixtures:

- 01: six-page digital PDF;
- 02: four-page image-only scanned PDF with Ukrainian and English ground-truth markers;
- 03: six-page true mixed PDF (digital pages, scanned pages, and a digital page with an embedded raster figure);
- 04: DOCX with real heading/list/table/OMML formula structures;
- 05: DOCX with six actual embedded PNG assets;
- 06: XLSX with four sheets, formula expressions and cached values;
- 07: eight-slide PPTX with actual embedded images on slides 3, 5 and 7;
- 08-12: semantic HTML, Markdown/TXT, CSV, EPUB, nested archive.

Output is written outside the repository:

`../sonne-benchmark-corpus-v2/`

It writes a `ground-truth/corpus.json` plus one JSON record per file. The generator validates file hashes, archive integrity, embedded image counts and OOXML XML well-formedness. If `source/` already contains files, the generator stops without replacing them; use `--force-rebuild-source` only when you intentionally want to rebuild it (the prior directory is renamed to a timestamped backup).

## 2. OfficeParser baseline

In one terminal, from the Sonne repo root:

```bash
npx vite --config benchmark/phase1-parser-bakeoff/vite.bakeoff.config.ts
```

Open `http://127.0.0.1:1425`, choose the root folder `sonne-benchmark-corpus-v2` (not just `source`) and run the baseline. It downloads `officeparser-bakeoff-results.json`. Save that download into `../sonne-benchmark-corpus-v2/results/officeparser/officeparser-bakeoff-results.json` before running the scorer.

The benchmark records exact ground-truth markers, sanitized text length, Base64 characters, embedded image data-URI count, AST node types and elapsed time. It never exports raw Base64 into the report.

## 3. Docling candidate (separate Python 3.12 environment)

Sonne's current macOS Python is 3.15.2, while the audited MinerU 4.x release line supports Python >=3.11,<3.15 and recommends 3.12. Do not reuse system Python 3.15 for the bake-off.

Install `uv` if not present:

```bash
brew install uv
```

Create an isolated Python 3.12 environment outside the repository:

```bash
uv python install 3.12
uv venv --python 3.12 ~/.sonne-parser-bakeoff-docling
source ~/.sonne-parser-bakeoff-docling/bin/activate
uv pip install --upgrade pip
uv pip install "docling[ocrmac]==2.151.1" psutil openpyxl
```

Run the Docling adapter:

```bash
python benchmark/phase1-parser-bakeoff/scripts/run_docling.py \
  --corpus ../sonne-benchmark-corpus-v2 \
  --ocr auto
```

The adapter saves lossless Docling JSON with `ImageRefMode.REFERENCED` and a separate Markdown export with image placeholders. For PDF it enables extraction of embedded bitmap pictures without generating full-page preview PNGs. It reports status, timings, pages, picture assets, tables, formulas, OCR warnings and per-page marker locators. With `--image-ocr tesseract`, it separately OCRs extracted DOCX/PPTX image assets to verify that the image binary was actually extracted. It does not call Ollama or remote inference services. Initial package/model installation requires downloading dependencies and local parser weights; once cached, conversion is local.

Available PDF OCR modes:

- `auto`: Docling's local engine selection (on macOS it probes OcrMac/Apple Vision first, then installed local engines; the actual recognized text and per-page marker coverage decide whether it is suitable for Ukrainian);
- `tesseract`: explicitly use the installed Tesseract CLI with Ukrainian and English language data;
- `off`: no OCR, useful to measure the baseline text layer and prove which scanned pages require OCR.

The `docling[ocrmac]` extra installs the macOS Vision OCR adapter. OCR engines are optional dependencies; a mode must not be assumed available merely because Docling itself imports successfully. The selected/usable engine and language support must be verified by the conversion results.

For Tesseract mode, install the CLI and point `TESSDATA_PREFIX` at local training data (Sonne already includes `eng.traineddata` and `ukr.traineddata` under `public/resources/tesseract/lang`):

```bash
brew install tesseract
export TESSDATA_PREFIX="$(pwd)/public/resources/tesseract/lang"
python benchmark/phase1-parser-bakeoff/scripts/run_docling.py \
  --corpus ../sonne-benchmark-corpus-v2 --ocr tesseract --image-ocr tesseract
```

`--image-ocr tesseract` is an optional second pass over extracted embedded image files. It is separate from PDF page OCR; if the CLI or either language pack is missing, the report records the failure rather than silently treating the image as analyzed.

## 4. MinerU 4.x (optional challenger, separate venv)

Do not install MinerU into the Docling environment. It has a distinct dependency and model stack.

```bash
uv venv --python 3.12 ~/.sonne-parser-bakeoff-mineru
source ~/.sonne-parser-bakeoff-mineru/bin/activate
uv pip install --upgrade pip
uv pip install "mineru>=4.0,<5"
```

Set telemetry off before running any optional MinerU tool:

```bash
export MINERU_TELEMETRY_DISABLED=1
```

Run `mineru-kit parse` only on the three PDF challenger fixtures. For digital PDFs use `--tier flash --ocr-mode txt`; for scanned/mixed PDFs use `--tier standard --ocr-mode ocr` after the required local models are prepared. First model-backed conversion may download model weights. Do not start its WebUI or API server for this bake-off.

## 5. PaddleOCR

PaddleOCR PP-StructureV3 is an advanced fallback candidate, not an always-on dependency. Its PP-OCRv5 model supports Ukrainian, but the default recognizer may not be the Ukrainian model. Do not install it until Docling and Tesseract/OcrMac results are available; then test it in its own Python 3.12 venv on the scanned PDF pages and image assets.

## 6. Interpretation rules

A parser is not successful merely because it returns non-empty output. Compare:

- exact required-text marker coverage;
- per-page digital/scanned/hybrid coverage;
- table cells, formula text and cached formula values;
- page/slide/sheet provenance;
- actual embedded image count and binary files;
- Base64 leakage into text;
- duration and peak RSS;
- partial/error warnings.

Never compare timings from different machines as if they were directly comparable. Run all parser candidates sequentially on the same M5 Pro and corpus, with Ollama inference stopped/unloaded to avoid RAM contention.

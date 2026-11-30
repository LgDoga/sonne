# Sonne Phase 1 parser benchmark — strict coverage patch v2

## Scope

Benchmark/tooling only. No production `src/`, `src-tauri/`, storage, database, model-routing, or UI application code is changed. No Git operations are performed by this patch.

## Changes

- `officeparser-bakeoff.ts`
  - Uses the documented direct `ast.to("chunks", { strategy, splitBy, ... })` configuration.
  - Keeps PDF page, PPTX slide, and XLSX sheet locators as separate dimensions.
  - Audits XLSX sheet/cell coordinates, formulas and cached values independently.
  - Audits DOCX table shape and image attachment binary signatures/byte lengths without placing Base64 in the report.
- `run_docling.py` + `coverage_gates.py`
  - Conversion success and content coverage are separate.
  - Strict coverage checks include PDF pages, PPTX slides, images/assets/OCR, DOCX table cells/shape, formula markers, XLSX sheets/formulas/cached values/cells, CSV row count/markers, archive integrity and Base64 leakage.
  - PPTX slides are emitted as slide counts/locators, not PDF pages.
  - Image assets must be non-empty files to count as extracted.
  - XLSX formula and forecast checks are driven by the ground-truth formula cell, pattern and cached-value list.
- `score_results.py`
  - Old reports without explicit strict coverage are `unassessed`, never assumed full.
  - Does not misreport legacy PPTX pageMarkerChecks as PDF page coverage.
- `run_pikepdf_images.py`
  - Standalone offline extraction/inventory of PDF image XObjects with source and asset SHA-256, object IDs and page/resource occurrences.
- `PDF_ASSET_ADAPTER_CONTRACT.md`
  - Benchmark-backed proposal for integrating Docling + pikepdf assets into Sonne's existing blob store.
- Python regression tests for strict gates, DOCX/CSV/archive audits and result normalization.

## Validation performed while preparing this patch

- Python `py_compile`: passed for all modified/new Python modules and tests.
- Python unit tests: 18 passed.
- Strict TypeScript check for `officeparser-bakeoff.ts`: passed with a minimal ambient `officeparser` module shim. This checks this browser benchmark source for TS correctness, but is not a substitute for the user's full app/npm build with the installed locked package.
- CLI `--help` smoke tests for Docling, pikepdf and scorer scripts: passed.
- Scorer regression check against previous uploaded OfficeParser/Docling reports: old reports are `unassessed`; PPTX does not show PDF page locator coverage.

The local parser runtimes and the real external corpus are on the user's Mac and have not been re-run by this patch author. Re-run instructions are below.

## Apply safely

From the Sonne repository root:

```bash
BACKUP="benchmark/phase1-parser-bakeoff.before-strict-coverage-$(date +%Y%m%d-%H%M%S)"
cp -R benchmark/phase1-parser-bakeoff "$BACKUP"
unzip -o ~/Downloads/sonne-phase1-benchmark-coverage-patch-v2.zip -d .
```

Keep the backup until the new OfficeParser and Docling reports pass inspection.

## Validate

```bash
python3 -m unittest discover \
  -s benchmark/phase1-parser-bakeoff/scripts \
  -p 'test_*py' -v
```

Run the OfficeParser browser benchmark and choose the root `sonne-benchmark-corpus-v2` folder (not only its `source/` subfolder):

```bash
npx vite --config benchmark/phase1-parser-bakeoff/vite.bakeoff.config.ts
```

Save the downloaded report to:
`../sonne-benchmark-corpus-v2/results/officeparser/officeparser-bakeoff-results.json`

Before rerunning Docling, preserve the existing result directory and use the already prepared local Tesseract data directory containing `eng`, `ukr` and `osd`:

```bash
RESULTS="../sonne-benchmark-corpus-v2/results"
STAMP="$(date +%Y%m%d-%H%M%S)"
[ ! -d "$RESULTS/docling-tesseract" ] || cp -R "$RESULTS/docling-tesseract" "$RESULTS/docling-tesseract-before-strict-coverage-$STAMP"
export TESSDATA_PREFIX="$HOME/.sonne-parser-bakeoff-tessdata"
"$HOME/.sonne-parser-bakeoff-docling/bin/python" \
  benchmark/phase1-parser-bakeoff/scripts/run_docling.py \
  --corpus ../sonne-benchmark-corpus-v2 \
  --ocr tesseract --image-ocr tesseract --threads 4 --timeout 240
```

Run the PDF image inventory on all three PDF fixtures (pikepdf's raw object count includes full-page scans, unlike the corpus `expected_images` illustration count):

```bash
for FILE in 01-digital-text.pdf 02-scanned.pdf 03-mixed-content.pdf; do
  NAME="${FILE%.pdf}"
  "$HOME/.sonne-pikepdf-bakeoff/bin/python" \
    benchmark/phase1-parser-bakeoff/scripts/run_pikepdf_images.py \
    --pdf "../sonne-benchmark-corpus-v2/source/$FILE" \
    --output "../sonne-benchmark-corpus-v2/results/pikepdf-$NAME"
done
```

Finally, normalize the two strict parser reports:

```bash
python3 benchmark/phase1-parser-bakeoff/scripts/score_results.py \
  ../sonne-benchmark-corpus-v2/results/officeparser/officeparser-bakeoff-results.json \
  ../sonne-benchmark-corpus-v2/results/docling-tesseract/report.json \
  --output ../sonne-benchmark-corpus-v2/results/score-summary-strict.json
```

Do not use the old pre-patch reports as proof of strict coverage; the scorer intentionally marks those `unassessed`.

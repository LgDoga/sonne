# Sonne PDF asset adapter — integration contract (proposal)

**Status:** benchmark-backed proposal; not production implementation.

## 1. Evidence and selected responsibilities

The controlled mixed-PDF fixture produced the following observations:

- Docling Standard 2.151.1 extracted the text/OCR markers and all six page locators, but produced `picture_count=0` and no external image assets for its expected embedded figure.
- Docling Native identified three bitmap resources on pages 2, 3 and 5 and returned their bounding boxes, but their `BitmapResource.image` and final `PictureItem.image` fields were `None` in the tested `docling-parse 7.28.0` environment.
- pikepdf 10.18.3 found three page image references and exported three raster assets with no errors in 737 ms. The references map to PDF objects 12 0, 18 0 and 25 0 on pages 2, 3 and 5.

This demonstrates a successful extraction path for the fixture, not universal coverage of every possible PDF image representation.

## 2. Pipeline responsibilities

### Docling Standard

Use as the structured text/OCR/table/layout parser. Preserve the original `ConversionResult` status, warnings, page coverage, item labels and provenance. Do not treat that status as proof that all graphics were extracted.

### Docling Native

Use as a lightweight secondary inventory/geometry source where needed. It can expose bitmap locations and geometry even where the tested backend did not attach pixel data. It must not be assumed to provide image bytes until the returned resource actually contains them.

### pikepdf

Use as a separate local PDF image-XObject extractor. Enumerate with `Page.get_images(recursive=True)`; avoid the deprecated `Page.images` property, which only reports direct page resources and omits images nested in Form XObjects. Extract each unique indirect image object once, hash the decoded asset, and keep each page/resource reference separately.

`objgen` (object number and generation) is scoped to one source PDF and is not a cross-document identity. The immutable original PDF SHA-256 is part of the asset occurrence identity. The extracted file SHA-256 is the content identity used for cross-source deduplication.

## 3. Canonical records

Store the binary bytes in the existing blob store, not SQLite and not Markdown/Base64. A PDF asset should have a record equivalent to:

```json
{
  "source_blob_sha256": "<original-pdf-sha256>",
  "parser": "pikepdf",
  "parser_version": "10.18.3",
  "asset_blob_sha256": "<decoded-image-sha256>",
  "asset_mime_type": "image/png",
  "pixel_width": 1190,
  "pixel_height": 1684,
  "pdf_object_number": 18,
  "pdf_object_generation": 0,
  "occurrences": [
    {
      "page_number": 3,
      "resource_name": "/Im2",
      "bbox_pdf_points": null,
      "role": "unclassified"
    }
  ]
}
```

The example `bbox_pdf_points: null` is deliberate: the tested pikepdf inventory records page and resource references but does not provide the displayed bounding box. Do not infer or fabricate it. Geometry may be populated from a separately validated source only after the mapping from that source to the PDF image object is demonstrated. When that mapping is unavailable, retain the page locator and mark geometry as unknown.

Separate `asset` identity from `occurrence` identity. One XObject can be reused on multiple pages or multiple times; the same bytes can appear under different object IDs. Deduplicate binary blobs by SHA-256, but never discard the list of page/resource occurrences.

## 4. Full-page scans versus embedded figures

The test fixture's PDF image inventory has three references:

- page 2: full-page raster scan;
- page 3: inline raster figure;
- page 5: full-page raster scan.

All three images are valid assets. The corpus `expected_images: 1` counts only the embedded illustration, not the two scanned page backgrounds. Therefore:

- `pdf_image_xobject_count` records all extracted image objects/references;
- `embedded_illustration_count` is a separate semantic/geometry classification;
- `scanned_page_count` is a page-level coverage dimension;
- do not compare the raw object count directly to `expected_images`.

Classification can use verified image-to-page transform/bounds and area ratios. A full-page scan may be the primary page visual, while a smaller image is an embedded illustration. Thresholds need fixture tests and must not be the only basis for a semantic role where geometry is ambiguous.

## 5. Completeness and failure handling

For every PDF, produce a coverage manifest with:

- original page count;
- digital text extraction coverage per page;
- OCR applied / not-required / failed state per page;
- bitmap/XObject references enumerated per page;
- binary assets extracted / decode failure / unsupported representation;
- repeated references and deduplicated assets;
- geometry available / unknown;
- tables and formulas recognized / not recognized;
- all warnings, errors and applicable fallback actions.

A parser returning success is not full-document success. Missing image bytes, missing expected formula markers, missing pages or unverified required locators result in partial coverage. Unreadable or unsupported elements must be surfaced for manual review, not silently dropped.

Keep the PDF source blob unchanged. Extraction runs into a bounded temporary directory; Rust validates output paths, size/pixel budgets and hashes before promoting binary assets to content-addressed storage. Partial/interrupted work is resumable and must not replace a previously complete extraction.

## 6. Known pikepdf limits to cover before production

`Page.get_images(recursive=True)` recursively finds image XObjects in Form XObjects. It is not by itself a guarantee of complete visual coverage:

- PDF inline images in content streams require a separate pass;
- vector graphics are not raster image XObjects;
- soft masks, alpha, color profiles, unusual filters and malformed streams need regression fixtures;
- resource enumeration is not a per-draw placement/bounding-box inventory;
- repeated uses may require occurrence-aware content-stream inspection beyond unique resource enumeration.

Where an image cannot be decoded, retain its object/resource/page metadata and report the failure. A bounded page crop/render fallback may be considered, but it must be marked as a derived rendering rather than original embedded image data.

## 7. Licensing and packaging gate

pikepdf is MPL-2.0. It can be used in a commercial closed-source application under MPL's terms; keep its license/notices and publish source-level changes made to pikepdf itself if any. Audit the licenses of the actual bundled wheel dependencies as well. This is a packaging/legal gate before bundling the sidecar, not a reason to reject the library.

## 8. Implementation boundary

This proposal does not call for replacing Sonne's storage layer. Keep the original blob, attachment identity/versioning, SHA-256 blob store, SQLite, FTS/vector indexes, archive security, resumable job leases and Ollama scheduling. The future Python 3.12 sidecar remains offline-only and is controlled by Rust/Tauri over stdin/stdout JSON Lines or another non-network local IPC channel. Never put image Base64 in text chunks or send large `number[]` payloads through UI IPC.

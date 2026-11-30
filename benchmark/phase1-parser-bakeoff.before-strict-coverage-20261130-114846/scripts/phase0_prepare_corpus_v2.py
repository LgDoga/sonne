#!/usr/bin/env python3
"""Prepare a reproducible, synthetic, ground-truthed Sonne document corpus.

Run from the Sonne repository root:
    python3 benchmark/phase1-parser-bakeoff/scripts/phase0_prepare_corpus_v2.py

The script first runs the repository's existing generate_benchmark.py, then
upgrades its incomplete fixtures (true mixed PDF, actual embedded DOCX/PPTX
images, a real DOCX table/list/formula, and XLSX cached formula values).
It writes outside the repository to ../sonne-benchmark-corpus-v2.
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
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

ROOT = Path.cwd().resolve()
CORPUS = ROOT.parent / "sonne-benchmark-corpus-v2"
SOURCE = CORPUS / "source"
GROUND = CORPUS / "ground-truth"
RESULTS = CORPUS / "results"

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture"
P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"

ET.register_namespace("w", W_NS)
ET.register_namespace("r", R_NS)
ET.register_namespace("wp", WP_NS)
ET.register_namespace("a", A_NS)
ET.register_namespace("pic", PIC_NS)
ET.register_namespace("p", P_NS)


def write_text(path: Path, value: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding="utf-8")


def save_json(path: Path, value: Any) -> None:
    write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def swift_source(output_dir: Path) -> str:
    # macOS-native deterministic fixture generation: AppKit/CoreGraphics only.
    return r'''import AppKit
import CoreGraphics
import CoreText
import Foundation

let out = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
let pageRect = CGRect(x: 0, y: 0, width: 595, height: 842)

func drawLines(_ lines: [String], into context: CGContext, fontSize: CGFloat = 18) {
    let attr: [NSAttributedString.Key: Any] = [
        .font: NSFont(name: "Arial", size: fontSize) ?? NSFont.systemFont(ofSize: fontSize),
        .foregroundColor: NSColor.black
    ]
    var y: CGFloat = 770
    for line in lines {
        let s = NSAttributedString(string: line, attributes: attr)
        let lineRef = CTLineCreateWithAttributedString(s)
        context.textPosition = CGPoint(x: 48, y: y)
        CTLineDraw(lineRef, context)
        y -= 54
    }
}

func makeRaster(_ lines: [String], width: Int = 1190, height: Int = 1684) -> CGImage {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
        isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    let gc = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = gc
    NSColor.white.setFill()
    NSBezierPath(rect: NSRect(x: 0, y: 0, width: width, height: height)).fill()
    let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont(name: "Arial", size: 42) ?? NSFont.systemFont(ofSize: 42),
        .foregroundColor: NSColor.black
    ]
    var y: CGFloat = CGFloat(height) - 150
    for line in lines {
        NSString(string: line).draw(at: NSPoint(x: 90, y: y), withAttributes: attrs)
        y -= 145
    }
    gc.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    return rep.cgImage!
}

func savePNG(_ image: CGImage, to url: URL) throws {
    let rep = NSBitmapImageRep(cgImage: image)
    let data = rep.representation(using: .png, properties: [:])!
    try data.write(to: url, options: .atomic)
}

// Six genuine raster images with readable, unique OCR markers.
for i in 1...6 {
    let marker = String(format: "VISUAL-ASSET-%02d", i)
    let lines = [
        "SONNE VISUAL FIXTURE",
        marker,
        i % 2 == 0 ? "Ukrainian: перевірка зображення" : "English: image extraction check",
        "Asset number \(i) of 6"
    ]
    try savePNG(makeRaster(lines), to: out.appendingPathComponent("visual-\(i).png"))
}
let mixedFigure = makeRaster(["MIXED-PDF-FIGURE", "Visible figure embedded in a mixed PDF", "DATA-LABEL-42"])
try savePNG(mixedFigure, to: out.appendingPathComponent("mixed-figure.png"))

func makePDF(_ filename: String, pageLines: [[String]], rasterPages: Set<Int>, hybridImagePages: Set<Int> = []) {
    let url = out.appendingPathComponent(filename) as CFURL
    var media = pageRect
    guard let ctx = CGContext(url, mediaBox: &media, nil) else { fatalError("Cannot create \(filename)") }
    for (index, lines) in pageLines.enumerated() {
        let page = index + 1
        ctx.beginPDFPage(nil)
        if rasterPages.contains(page) {
            let image = makeRaster(lines)
            ctx.draw(image, in: pageRect)
        } else {
            drawLines(lines, into: ctx)
            if hybridImagePages.contains(page) {
                let image = makeRaster(["MIXED-PDF-FIGURE", "DATA-LABEL-42"])
                ctx.draw(image, in: CGRect(x: 80, y: 120, width: 420, height: 260))
            }
        }
        ctx.endPDFPage()
    }
    ctx.closePDF()
}

let digitalPages = (1...6).map { i in [
    "Sonne digital PDF fixture",
    "DIGITAL-PDF-PAGE-\(String(format: "%03d", i))",
    "Український рядок сторінки \(i): ґ, є, і, ї.",
    "English line on page \(i): exact extraction marker.",
    "Control value: \(1000 + i)"
] }
makePDF("01-digital-text.pdf", pageLines: digitalPages, rasterPages: [])

let scannedPages = (1...4).map { i in [
    "Sonne scanned PDF fixture",
    "SCANNED-PDF-PAGE-\(String(format: "%03d", i))",
    "Український OCR рядок \(i): перевірка тексту.",
    "English OCR line \(i): scanned page content.",
    "Scanned control value: \(2000 + i)"
] }
makePDF("02-scanned.pdf", pageLines: scannedPages, rasterPages: Set(1...4))

let mixedPages = [
    ["Mixed PDF page 1", "MIXED-PAGE-001-DIGITAL", "Native digital text on page one", "Сторінка один: цифровий текст."],
    ["Mixed PDF page 2", "MIXED-PAGE-002-SCANNED", "Сторінка два: сканований текст.", "English scanned text on page two."],
    ["Mixed PDF page 3", "MIXED-PAGE-003-HYBRID", "Digital text plus an embedded raster figure", "Figure marker: MIXED-PDF-FIGURE"],
    ["Mixed PDF page 4", "MIXED-PAGE-004-DIGITAL", "Native text page four", "Контроль: змішаний документ."],
    ["Mixed PDF page 5", "MIXED-PAGE-005-SCANNED", "Сканована сторінка п'ять.", "English OCR text page five."],
    ["Mixed PDF page 6", "MIXED-PAGE-006-DIGITAL", "Native text final page", "MIXED-PDF-END-OF-DOCUMENT"]
]
makePDF("03-mixed-content.pdf", pageLines: mixedPages, rasterPages: [2, 5], hybridImagePages: [3])
'''


def run_base_generator(force_rebuild_source: bool = False) -> None:
    generator = ROOT / "generate_benchmark.py"
    if not generator.is_file():
        raise SystemExit("Не знайдено generate_benchmark.py. Запусти скрипт із кореня Sonne.")

    # The original generator derives its output path from cwd and writes to
    # ../sonne-benchmark-corpus. Run it from a temporary nested work directory
    # so it cannot overwrite a user's existing v1 benchmark corpus or results.
    with tempfile.TemporaryDirectory(prefix="sonne-base-generator-", dir=ROOT.parent) as temp_name:
        temp_root = Path(temp_name)
        work_dir = temp_root / "work"
        work_dir.mkdir(parents=True, exist_ok=True)
        subprocess.run([sys.executable, str(generator)], cwd=work_dir, check=True)
        base_source = temp_root / "sonne-benchmark-corpus" / "source"
        if not base_source.is_dir():
            raise SystemExit(f"Ізольований базовий генератор не створив {base_source}")

        existing = SOURCE.exists() and any(SOURCE.iterdir())
        if existing and not force_rebuild_source:
            raise SystemExit(
                f"{SOURCE} уже містить файли. Нічого не перезаписано. "
                "Для свідомої перебудови додай --force-rebuild-source; "
                "поточний source буде перейменовано в backup."
            )
        if existing:
            stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
            backup = SOURCE.with_name(f"source.backup-{stamp}")
            suffix = 1
            while backup.exists():
                backup = SOURCE.with_name(f"source.backup-{stamp}-{suffix}")
                suffix += 1
            SOURCE.rename(backup)
            print(f"Existing benchmark source preserved at: {backup}")

        SOURCE.mkdir(parents=True, exist_ok=True)
        copied = 0
        for source_file in sorted(base_source.iterdir()):
            if source_file.is_file():
                shutil.copy2(source_file, SOURCE / source_file.name)
                copied += 1
        if copied < 13:
            raise SystemExit(
                f"Базовий corpus неповний: скопійовано {copied} файлів, очікується не менше 13"
            )


def run_swift_assets() -> None:
    swift = Path(tempfile.gettempdir()) / f"sonne-corpus-v2-{os.getpid()}.swift"
    write_text(swift, swift_source(SOURCE))
    try:
        subprocess.run(["swift", str(swift), str(SOURCE)], cwd=ROOT, check=True)
    finally:
        swift.unlink(missing_ok=True)


def picture_xml(image_name: str, relationship_id: str, picture_id: int, cx: int = 5_486_400, cy: int = 3_086_100) -> str:
    return f'''<w:p><w:r><w:drawing>
      <wp:inline distT="0" distB="0" distL="0" distR="0">
        <wp:extent cx="{cx}" cy="{cy}"/>
        <wp:docPr id="{picture_id}" name="{image_name}" descr="Ground-truth image {picture_id}"/>
        <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic><pic:nvPicPr><pic:cNvPr id="{picture_id}" name="{image_name}"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill><a:blip r:embed="{relationship_id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
            <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
          </pic:pic>
        </a:graphicData></a:graphic>
      </wp:inline>
    </w:drawing></w:r></w:p>'''


def replace_zip(path: Path, replacements: dict[str, bytes], additions: dict[str, bytes] | None = None) -> None:
    additions = additions or {}
    temp = path.with_suffix(path.suffix + ".v2.tmp")
    with zipfile.ZipFile(path, "r") as src, zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED) as dst:
        written = set()
        for item in src.infolist():
            if item.filename in replacements:
                dst.writestr(item, replacements[item.filename])
                written.add(item.filename)
            elif item.filename in additions:
                dst.writestr(item, additions[item.filename])
                written.add(item.filename)
            else:
                dst.writestr(item, src.read(item.filename))
        for name, data in replacements.items():
            if name not in written:
                dst.writestr(name, data)
        for name, data in additions.items():
            if name not in written:
                dst.writestr(name, data)
    temp.replace(path)


def add_docx_images() -> None:
    path = SOURCE / "05-images.docx"
    with zipfile.ZipFile(path) as archive:
        document = archive.read("word/document.xml").decode("utf-8")
        content_types = archive.read("[Content_Types].xml").decode("utf-8")
    if "xmlns:r=" not in document:
        document = document.replace("xmlns:w=", f'xmlns:r="{R_NS}" xmlns:wp="{WP_NS}" xmlns:a="{A_NS}" xmlns:pic="{PIC_NS}" xmlns:w=', 1)
    else:
        for prefix, uri in (("wp", WP_NS), ("a", A_NS), ("pic", PIC_NS)):
            if f"xmlns:{prefix}=" not in document:
                document = document.replace("xmlns:w=", f'xmlns:{prefix}="{uri}" xmlns:w=', 1)
    picture_paragraphs = []
    relationships = []
    additions: dict[str, bytes] = {}
    for index in range(1, 7):
        filename = f"image{index}.png"
        rid = f"rIdImage{index}"
        picture_paragraphs.append(picture_xml(filename, rid, index))
        relationships.append(
            f'<Relationship Id="{rid}" Type="{R_NS}/image" Target="media/{filename}"/>'
        )
        additions[f"word/media/{filename}"] = (SOURCE / f"visual-{index}.png").read_bytes()
    document = document.replace("</w:body>", "".join(picture_paragraphs) + "</w:body>")
    if "Extension=\"png\"" not in content_types:
        content_types = content_types.replace("</Types>", '<Default Extension="png" ContentType="image/png"/></Types>')
    rels = (
        f'<Relationships xmlns="{PKG_REL_NS}">' + "".join(relationships) + "</Relationships>"
    ).encode()
    replace_zip(path, {
        "word/document.xml": document.encode(),
        "[Content_Types].xml": content_types.encode(),
        "word/_rels/document.xml.rels": rels,
    }, additions)


def make_real_structured_docx() -> None:
    path = SOURCE / "04-structured.docx"
    # Replace the previous paragraph-only fixture with real OOXML structures.
    paragraphs = []
    def p(text: str, style: str | None = None, num: tuple[int, int] | None = None) -> str:
        ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
        if num:
            ppr = f'<w:pPr><w:numPr><w:ilvl w:val="{num[0]}"/><w:numId w:val="{num[1]}"/></w:numPr></w:pPr>'
        return f'<w:p>{ppr}<w:r><w:t xml:space="preserve">{xml_escape(text)}</w:t></w:r></w:p>'
    paragraphs.append(p("Структурований звіт Sonne", "Title"))
    paragraphs.append(p("1. Призначення документа", "Heading1"))
    paragraphs.append(p("Це контрольний DOCX українською та англійською мовами."))
    paragraphs.append(p("DOCX-REQUIRED-MARKER-001"))
    paragraphs.append(p("2. Вимоги та підпункти", "Heading1"))
    paragraphs.append(p("Верхній рівень списку", num=(0, 1)))
    paragraphs.append(p("Вкладений пункт рівня два", num=(1, 1)))
    paragraphs.append(p("Ще один пункт верхнього рівня", num=(0, 1)))
    paragraphs.append(p("3. Контрольна таблиця", "Heading1"))
    cells = [
        ["Вимога", "Контрольне значення", "Статус"],
        ["Доступність", "99.95%", "Виконано"],
        ["Час відповіді", "250 ms", "Частково"],
        ["Резервна копія", "24 години", "Не виконано"],
    ]
    rows = []
    for row in cells:
        tcs = "".join(
            f'<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>{p(cell)}</w:tc>'
            for cell in row
        )
        rows.append(f"<w:tr>{tcs}</w:tr>")
    table = (
        '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9000" w:type="dxa"/></w:tblPr>'
        '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>'
        + "".join(rows) + "</w:tbl>"
    )
    paragraphs.append(table)
    paragraphs.append(p("4. Математична формула", "Heading1"))
    paragraphs.append('<m:oMathPara><m:oMath><m:r><m:t>F = m · a</m:t></m:r></m:oMath></m:oMathPara>')
    paragraphs.append(p("END-OF-DOCX-SONNE-2026"))
    paragraphs.append(p("Багатомовний контрольний текст: Україна / English."))
    document = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="{W_NS}" xmlns:r="{R_NS}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
<w:body>{''.join(paragraphs)}<w:sectPr/></w:body></w:document>'''
    styles = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="{W_NS}">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:outlineLvl w:val="0"/></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>
</w:styles>'''
    numbering = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="{W_NS}">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="–"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>
</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>'''
    content_types = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="{CT_NS}">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>'''
    rels = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{PKG_REL_NS}">
<Relationship Id="rId1" Type="{R_NS}/officeDocument" Target="word/document.xml"/>
</Relationships>'''
    doc_rels = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{PKG_REL_NS}">
<Relationship Id="rIdStyles" Type="{R_NS}/styles" Target="styles.xml"/>
<Relationship Id="rIdNumbering" Type="{R_NS}/numbering" Target="numbering.xml"/>
</Relationships>'''
    tmp = path.with_suffix(".docx.v2.tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/document.xml", document)
        z.writestr("word/styles.xml", styles)
        z.writestr("word/numbering.xml", numbering)
        z.writestr("word/_rels/document.xml.rels", doc_rels)
    tmp.replace(path)


def xml_escape(value: str) -> str:
    return (value.replace("&", "&amp;").replace("<", "&lt;")
            .replace(">", "&gt;").replace('"', "&quot;"))


def add_pptx_images() -> None:
    path = SOURCE / "07-visual-slides.pptx"
    replacements: dict[str, bytes] = {}
    additions: dict[str, bytes] = {}
    with zipfile.ZipFile(path) as archive:
        ct = archive.read("[Content_Types].xml").decode()
        presentation = archive.read("ppt/presentation.xml").decode()
        presentation_rels = archive.read("ppt/_rels/presentation.xml.rels").decode()

        # Add a minimal blank master/layout relationship chain. The v1 fixture
        # was only a ZIP with presentation/slide XML, which is insufficient for
        # robust OOXML parser comparison.
        if "<p:sldMasterIdLst>" not in presentation:
            presentation = presentation.replace(
                "<p:sldIdLst>",
                '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdSonneMaster"/></p:sldMasterIdLst><p:sldIdLst>',
                1,
            )
        if "<p:notesSz" not in presentation:
            presentation = presentation.replace(
                "</p:presentation>",
                '<p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
                1,
            )
        if 'Id="rIdSonneMaster"' not in presentation_rels:
            presentation_rels = presentation_rels.replace(
                "</Relationships>",
                '<Relationship Id="rIdSonneMaster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/></Relationships>',
                1,
            )

        master_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="{A_NS}" xmlns:r="{R_NS}" xmlns:p="{P_NS}">
 <p:cSld name="Sonne Benchmark Master"><p:spTree>
  <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
 </p:spTree></p:cSld>
 <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
 <p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="rIdLayout"/></p:sldLayoutIdLst>
</p:sldMaster>'''
        layout_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="{A_NS}" xmlns:r="{R_NS}" xmlns:p="{P_NS}" type="blank" preserve="1">
 <p:cSld name="Blank"><p:spTree>
  <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
 </p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>'''
        master_rels = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{PKG_REL_NS}"><Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>'''
        layout_rels = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{PKG_REL_NS}"><Relationship Id="rIdMaster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>'''
        additions.update({
            "ppt/slideMasters/slideMaster1.xml": master_xml.encode(),
            "ppt/slideMasters/_rels/slideMaster1.xml.rels": master_rels.encode(),
            "ppt/slideLayouts/slideLayout1.xml": layout_xml.encode(),
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels": layout_rels.encode(),
        })

        visual_index = 0
        for slide_no in range(1, 9):
            slide_path = f"ppt/slides/slide{slide_no}.xml"
            xml = archive.read(slide_path).decode()
            rels: list[str] = [
                '<Relationship Id="rIdSonneLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
            ]
            if slide_no in (3, 5, 7):
                visual_index += 1
                rid = f"rIdSonneImage{visual_index}"
                image_name = f"sonne-visual-{visual_index}.png"
                pic = f'''<p:pic><p:nvPicPr><p:cNvPr id="{100+visual_index}" name="{image_name}" descr="VISUAL-ASSET-{visual_index:02d}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr></p:nvPicPr>
<p:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
<p:spPr><a:xfrm><a:off x="1000000" y="2000000"/><a:ext cx="4000000" cy="2250000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'''
                xml = xml.replace("</p:spTree>", pic + "</p:spTree>", 1)
                rels.append(
                    f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/{image_name}"/>'
                )
                additions[f"ppt/media/{image_name}"] = (SOURCE / f"visual-{visual_index}.png").read_bytes()
            replacements[slide_path] = xml.encode()
            rel_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{PKG_REL_NS}">{''.join(rels)}</Relationships>'''
            replacements[f"ppt/slides/_rels/slide{slide_no}.xml.rels"] = rel_xml.encode()

        replacements["ppt/presentation.xml"] = presentation.encode()
        replacements["ppt/_rels/presentation.xml.rels"] = presentation_rels.encode()
        if 'Extension="png"' not in ct:
            ct = ct.replace("</Types>", '<Default Extension="png" ContentType="image/png"/></Types>')
        for part, content_type in (
            ("/ppt/slideMasters/slideMaster1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"),
            ("/ppt/slideLayouts/slideLayout1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"),
        ):
            if f'PartName="{part}"' not in ct:
                ct = ct.replace("</Types>", f'<Override PartName="{part}" ContentType="{content_type}"/></Types>')
        replacements["[Content_Types].xml"] = ct.encode()
    replace_zip(path, replacements, additions)

def patch_xlsx_cached_values() -> dict[str, Any]:
    path = SOURCE / "06-multisheet.xlsx"
    # Expected Sales rows are 1..120; source generator's D = round(i*137.29, 2).
    sales_total = round(sum(round(i * 137.29, 2) for i in range(1, 121)), 2)
    with zipfile.ZipFile(path) as archive:
        replacements: dict[str, bytes] = {}
        for name in archive.namelist():
            if not name.startswith("xl/worksheets/sheet") or not name.endswith(".xml"):
                continue
            root = ET.fromstring(archive.read(name))
            ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
            changed = False
            for cell in root.findall(".//x:c", ns):
                formula = cell.find("x:f", ns)
                if formula is None:
                    continue
                ref = cell.attrib.get("r", "")
                value = None
                if name.endswith("sheet1.xml") and ref == "B3":
                    value = sales_total
                elif name.endswith("sheet4.xml") and ref.startswith("D"):
                    try:
                        row = int(ref[1:])
                        month = row - 1
                        value = (10000 + month * 500) - (6000 + month * 200)
                    except ValueError:
                        pass
                if value is not None:
                    v = cell.find("x:v", ns)
                    if v is None:
                        v = ET.SubElement(cell, f"{{{ns['x']}}}v")
                    v.text = str(value)
                    changed = True
            if changed:
                replacements[name] = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        # Add strict worksheet content-type overrides; the v1 fixture only
        # declared workbook.xml and relied on generic application/xml defaults.
        content_types = ET.fromstring(archive.read("[Content_Types].xml"))
        ct_ns = "{http://schemas.openxmlformats.org/package/2006/content-types}"
        existing_parts = {node.attrib.get("PartName") for node in content_types.findall(f"{ct_ns}Override")}
        for sheet_no in range(1, 5):
            part_name = f"/xl/worksheets/sheet{sheet_no}.xml"
            if part_name not in existing_parts:
                ET.SubElement(content_types, f"{ct_ns}Override", {
                    "PartName": part_name,
                    "ContentType": "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
                })
        replacements["[Content_Types].xml"] = ET.tostring(content_types, encoding="utf-8", xml_declaration=True)

        wb = ET.fromstring(archive.read("xl/workbook.xml"))
        calc = wb.find("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}calcPr")
        if calc is None:
            calc = ET.SubElement(wb, "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}calcPr")
        calc.set("fullCalcOnLoad", "1")
        calc.set("forceFullCalc", "1")
        replacements["xl/workbook.xml"] = ET.tostring(wb, encoding="utf-8", xml_declaration=True)
    replace_zip(path, replacements)
    return {
        "formula": "SUM(Sales!D2:D121)",
        "cell": "Summary!B3",
        "cached_value": sales_total,
        "forecast_formula_pattern": "D2:D13 = B(row)-C(row)",
        "forecast_cached_values": [4000 + i * 300 for i in range(1, 13)],
    }


def build_ground_truth(xlsx_truth: dict[str, Any]) -> None:
    digital_pages = [f"DIGITAL-PDF-PAGE-{i:03d}" for i in range(1, 7)]
    scanned_pages = [f"SCANNED-PDF-PAGE-{i:03d}" for i in range(1, 5)]
    mixed_pages = [
        "MIXED-PAGE-001-DIGITAL", "MIXED-PAGE-002-SCANNED",
        "MIXED-PAGE-003-HYBRID", "MIXED-PAGE-004-DIGITAL",
        "MIXED-PAGE-005-SCANNED", "MIXED-PAGE-006-DIGITAL",
    ]
    records: list[dict[str, Any]] = [
        {"file": "01-digital-text.pdf", "format": "pdf", "page_count": 6,
         "page_markers": digital_pages, "scanned_pages": [], "expected_images": 0,
         "required_text": digital_pages + ["Український рядок сторінки 1: ґ, є, і, ї.", "English line on page 6"]},
        {"file": "02-scanned.pdf", "format": "pdf", "page_count": 4,
         "page_markers": scanned_pages, "scanned_pages": [1, 2, 3, 4], "expected_images": 0,
         "required_text": scanned_pages + ["Український OCR рядок 1", "English OCR line 4"]},
        {"file": "03-mixed-content.pdf", "format": "pdf", "page_count": 6,
         "page_markers": mixed_pages, "scanned_pages": [2, 5], "hybrid_image_pages": [3],
         "expected_images": 1, "required_text": mixed_pages,
         "embedded_image_markers": ["MIXED-PDF-FIGURE", "DATA-LABEL-42"]},
        {"file": "04-structured.docx", "format": "docx", "expected_images": 0,
         "required_text": ["Структурований звіт Sonne", "DOCX-REQUIRED-MARKER-001", "Верхній рівень списку", "Вкладений пункт рівня два", "END-OF-DOCX-SONNE-2026"],
         "headings": ["1. Призначення документа", "2. Вимоги та підпункти", "3. Контрольна таблиця", "4. Математична формула"],
         "table_cells": [["Вимога", "Контрольне значення", "Статус"], ["Доступність", "99.95%", "Виконано"], ["Час відповіді", "250 ms", "Частково"], ["Резервна копія", "24 години", "Не виконано"]],
         "formula_text": ["F = m · a"], "nested_list_levels": [0, 1, 0]},
        {"file": "05-images.docx", "format": "docx", "expected_images": 6,
         "required_text": [f"IMAGE-{i:02d}" for i in range(1, 7)] + ["Документ із контрольними ілюстраціями"],
         "embedded_image_markers": [f"VISUAL-ASSET-{i:02d}" for i in range(1, 7)]},
        {"file": "06-multisheet.xlsx", "format": "xlsx", "expected_images": 0,
         "required_text": ["Summary", "Sales", "Expenses", "Forecast"],
         "sheets": ["Summary", "Sales", "Expenses", "Forecast"],
         "formulas": [xlsx_truth],
         "table_cells": [["Summary", "A1", "Показник"], ["Summary", "B2", "120"], ["Summary", "B3", str(xlsx_truth["cached_value"])]]},
        {"file": "07-visual-slides.pptx", "format": "pptx", "page_count": 8,
         "expected_images": 3, "image_slides": [3, 5, 7],
         "page_markers": [f"SONNE-SLIDE-{i:02d}" for i in range(1, 9)],
         "required_text": [f"SONNE-SLIDE-{i:02d}" for i in range(1, 9)],
         "embedded_image_markers": ["VISUAL-ASSET-01", "VISUAL-ASSET-02", "VISUAL-ASSET-03"]},
        {"file": "08-semantic.html", "format": "html", "expected_images": 0,
         "required_text": ["Звіт про тестування Sonne", "Таблиця показників", "Перший контрольний пункт"]},
        {"file": "09-text-and-markdown.md", "format": "markdown", "expected_images": 0,
         "required_text": ["ґ, є, і, ї", "Вкладений елемент", "END-OF-DOCUMENT-SONNE-2026"]},
        {"file": "09-text-and-markdown.txt", "format": "text", "expected_images": 0,
         "required_text": ["ґ, є, і, ї", "Вкладений елемент", "END-OF-DOCUMENT-SONNE-2026"]},
        {"file": "10-data.csv", "format": "csv", "expected_images": 0,
         "row_count": 121, "required_text": ["Хмельницький", "Українські символи: ґ, є, і, ї"]},
        {"file": "11-book.epub", "format": "epub", "expected_images": 0,
         "chapter_count": 6, "required_text": [f"BOOK-CHAPTER-{i:02d}-END" for i in range(1, 7)]},
        {"file": "12-nested-archive.zip", "format": "archive", "expected_images": 0,
         "archive_entries": ["readme.txt", "level1/inner-one.zip", "level1/deeper/inner-two.zip"],
         "required_text": ["ARCHIVE-ROOT-SONNE"]},
    ]
    for record in records:
        file = SOURCE / record["file"]
        record["size_bytes"] = file.stat().st_size
        record["sha256"] = hashlib.sha256(file.read_bytes()).hexdigest()
        save_json(GROUND / f"{file.stem}.json", record)
    save_json(GROUND / "corpus.json", {
        "schema_version": 2,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "generator": "Sonne Phase 0 corpus v2",
        "note": "Synthetic deterministic fixtures. Ground truth is exact for text markers, structural elements and declared binary assets.",
        "files": records,
    })


def validate_corpus() -> None:
    expected_count = 13  # TXT and Markdown are separate files.
    source_files = sorted(p for p in SOURCE.iterdir() if p.is_file())
    gt = json.loads((GROUND / "corpus.json").read_text(encoding="utf-8"))
    if len(gt["files"]) != expected_count:
        raise RuntimeError(f"Expected {expected_count} source records, got {len(gt['files'])}")
    for record in gt["files"]:
        path = SOURCE / record["file"]
        if not path.exists() or path.stat().st_size != record["size_bytes"]:
            raise RuntimeError(f"Missing or size mismatch: {path.name}")
        if hashlib.sha256(path.read_bytes()).hexdigest() != record["sha256"]:
            raise RuntimeError(f"SHA-256 mismatch: {path.name}")
        if path.suffix.lower() in {".docx", ".xlsx", ".pptx", ".epub", ".zip"}:
            with zipfile.ZipFile(path) as z:
                bad = z.testzip()
                if bad:
                    raise RuntimeError(f"Corrupt OOXML/archive member {bad} in {path.name}")
                for member in z.namelist():
                    if member.endswith((".xml", ".rels")):
                        try:
                            ET.fromstring(z.read(member))
                        except ET.ParseError as e:
                            raise RuntimeError(f"Invalid XML {path.name}:{member}: {e}")
    expected_images = {
        "05-images.docx": 6,
        "07-visual-slides.pptx": 3,
    }
    for filename, count in expected_images.items():
        with zipfile.ZipFile(SOURCE / filename) as z:
            images = [n for n in z.namelist() if "/media/" in n and n.lower().endswith(".png")]
            if len(images) != count:
                raise RuntimeError(f"{filename}: expected {count} embedded PNGs, got {len(images)}")
    # Confirm the PDF fixture types at least at file-level (page-specific PDF
    # extraction and OCR ground truth is validated by the parser bake-off).
    for name in ("01-digital-text.pdf", "02-scanned.pdf", "03-mixed-content.pdf"):
        if not (SOURCE / name).read_bytes().startswith(b"%PDF"):
            raise RuntimeError(f"Not a PDF: {name}")
    print(f"Corpus validated: {len(source_files)} files, {len(gt['files'])} ground-truth records")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-base-generator", action="store_true", help="Upgrade an existing source corpus in place")
    parser.add_argument("--force-rebuild-source", action="store_true", help="Back up and replace an existing v2 source directory")
    args = parser.parse_args()
    for folder in (SOURCE, GROUND, RESULTS):
        folder.mkdir(parents=True, exist_ok=True)
    if not args.skip_base_generator:
        run_base_generator(force_rebuild_source=args.force_rebuild_source)
    elif not any(SOURCE.iterdir()):
        raise SystemExit("--skip-base-generator requested, але source/ порожній. Спочатку запусти без цього прапорця.")
    run_swift_assets()
    make_real_structured_docx()
    add_docx_images()
    add_pptx_images()
    xlsx_truth = patch_xlsx_cached_values()
    build_ground_truth(xlsx_truth)
    write_text(CORPUS / "README.md", """# Sonne parser bake-off corpus v2\n\nGenerated locally on macOS using the repository's generator plus AppKit/CoreGraphics fixtures.\n\n- Includes native-text, scanned, and true mixed PDF pages.\n- Includes real embedded PNG assets in DOCX and PPTX.\n- Includes actual DOCX table/list/OMML formula structures.\n- Includes XLSX formula expressions and cached result values.\n- Ground-truth JSON records exact text markers, expected page/slide/sheet locators, table cells, formula values, and asset counts.\n\nAll data is synthetic. No network calls or cloud AI are used by the generator.\n\nThe `results/` directory is reserved for parser bake-off output.\n""")
    validate_corpus()
    print(f"Source: {SOURCE}")
    print(f"Ground truth: {GROUND}")
    print(f"Results: {RESULTS}")


if __name__ == "__main__":
    main()

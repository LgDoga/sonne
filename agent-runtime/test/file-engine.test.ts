import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { FileWorkers, runFile } from "../src/files/runtime.js";
import { extract, recognize } from "../workers/extract.mjs";

const corpus = process.env.SONNE_FILE_CORPUS;
const scratch = async (t: import("node:test").TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "sonne-file-engine-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};
async function units(job: Record<string, unknown>) {
  return Array.fromAsync(extract(job));
}

test("quoted multiline TSV carries one-based cell locators; Cyrillic survives UTF-16", async t => {
  const dir = await scratch(t);
  const source = join(dir, "sample.tsv");
  await writeFile(source, Buffer.from('\uFEFFназва\tзначення\r\n"А\nБ"\t"2""3"\r\n', "utf16le"));
  const result = await units({ source, kind: "delimited", extension: "tsv" });
  assert.deepEqual(result.map(u => [u.locator.cell, u.text]), [
    [[1,1],"назва"], [[1,2],"значення"], [[2,1],"А\nБ"], [[2,2],'2"3'],
  ]);
});

test("text worker emits bounded frames and resumes on a stored ordinal", async t => {
  const dir = await scratch(t);
  const source = join(dir, "sample");
  await writeFile(source, "ґ".repeat(2_000_000));
  const worker = spawn(process.execPath, [fileURLToPath(new URL("../workers/file-worker.mjs", import.meta.url))]);
  const closed = once(worker, "close");
  worker.stdin.write(JSON.stringify({ kind: "text", stage: "extraction", source, checkpoint: 3 }) + "\n");
  const frames = [];
  for await (const line of (await import("node:readline")).createInterface({ input: worker.stdout })) {
    assert.ok(Buffer.byteLength(line) < 4 * 1024 * 1024);
    const frame = JSON.parse(line);
    frames.push(frame);
    if (frame.kind === "batch") worker.stdin.write(JSON.stringify({ kind: "ack", through: frame.units.at(-1).ordinal }) + "\n");
    if (frame.kind === "end" || frame.kind === "error") worker.stdin.end('{"kind":"shutdown"}\n');
  }
  assert.deepEqual(await closed, [0, null]);
  const records = frames.flatMap(f => f.units ?? []);
  assert.ok(records.length > 128);
  assert.deepEqual(records.map(u => u.ordinal), records.map((_, i) => i + 3));
  assert.equal(frames.at(-1).expected, records.length + 3);
});

test("an active OCR holds its CPU slot until termination; queued cancellation does not start work", async () => {
  const cpu = new FileWorkers();
  const run = { taskId: randomUUID(), stage: "ocr" as const, priority: "background" as const, checkpoint: 0 };
  const active = new AbortController(), queued = new AbortController();
  const entered = Promise.withResolvers<void>(), reaped = Promise.withResolvers<void>();
  const job = cpu.use(run, active.signal, async () => { entered.resolve(); await reaped.promise; });
  await entered.promise;
  let called = false;
  const waiting = cpu.use(run, queued.signal, async () => { called = true; });
  active.abort();
  queued.abort();
  await assert.rejects(waiting);
  assert.equal(called, false);
  reaped.resolve();
  await job;
});

test("cached Vision and unsupported assets consume no inference permit", async () => {
  const methods: string[] = [];
  const host = { request: async (method: string, args: { ordinal: number }) => {
    methods.push(method);
    if (method === "file_result") return true;
    return args.ordinal === 0 ? { skip: true } : args.ordinal === 1 ? { asset: { id: "huge", size: 20000000 } } : { asset: null };
  }};
  const result = await runFile({ taskId: randomUUID(), checkpoint: 0, priority: "required", stage: "vision" }, host as never, new AbortController().signal);
  assert.deepEqual(result, { expected: 2 });
  assert.deepEqual(methods, ["file_next", "file_next", "file_result", "file_next"]);
});

test("existing six-image DOCX preserves occurrences and digital PDF inventories six rendered pages", { skip: !corpus }, async t => {
  const dir = await scratch(t);
  const doc = await units({ source: resolve(corpus!, "05-images.docx"), kind: "office", extension: "docx", scratch: dir });
  assert.equal(doc.filter(u => u.asset?.type === "image").length, 6);
  const pdf = await units({ source: resolve(corpus!, "01-digital-text.pdf"), kind: "pdf", scratch: dir });
  assert.deepEqual(pdf.filter(u => u.locator.role === "rendered-page").map(u => u.locator.page), [1,2,3,4,5,6]);
  assert.match(pdf.map(u => u.text).join(" "), /DIGITAL-PDF-PAGE-006/);
});

test("scanned PDF yields OCR evidence using the bundled English and Ukrainian data", { skip: !corpus || process.env.SONNE_FILE_OCR !== "1" }, async t => {
  const dir = await scratch(t);
  const pdf = await units({ source: resolve(corpus!, "02-scanned.pdf"), kind: "pdf", scratch: dir });
  const pages = pdf.filter(u => u.locator.role === "rendered-page");
  assert.equal(pages.length, 4);
  const reuse = { worker: undefined as { terminate(): Promise<void> } | undefined };
  t.after(() => reuse.worker?.terminate());
  const text = await recognize(join(dir, pages[0].asset.slot), fileURLToPath(new URL("../../public/resources/tesseract/lang/", import.meta.url)), reuse);
  assert.match(text, /SCANNED-PDF-PAGE-001/i);
  assert.match(text, /Українськ/i);
});

test("losing the native input pipe terminates the supervised file child", async () => {
  const worker = spawn(process.execPath, [fileURLToPath(new URL("../workers/file-worker.mjs", import.meta.url))]);
  const exit = once(worker, "close");
  worker.stdin.end();
  const [code, signal] = await exit;
  assert.ok(signal === "SIGKILL" || (typeof code === "number" && code !== 0));
});

import { assembleReport } from "../src/files/report.js";
import { documentCoverageRequest, requiresOrderedReport } from "../src/shared/contextManager.js";
import { runChat } from "../src/chat-engine.js";

const pdfQuestion = "Проаналізуй усі сторінки прикріпленого PDF-документа. Для кожної сторінки окремо наведи заголовок, основний зміст, числові дані та контрольні ідентифікатори.";
const docQuestion = "Детально проаналізуй весь прикріплений документ. Окремо опиши кожне зображення, його вміст, видимий текст та зв'язок із текстом документа. Не пропускай жодного зображення.";
const meta = { name: null, page: null, slide: null, paragraph: null };
const row = (ordinal: number, kind: string, text: string, y: number | null = null) => ({ ordinal, kind, text, y, offset: 0 });

test("manual PDF and DOCX requests select structural coverage while a single-page question remains targeted", () => {
  assert.equal(documentCoverageRequest(pdfQuestion), "pages");
  assert.equal(documentCoverageRequest(docQuestion), "images");
  assert.equal(documentCoverageRequest("What is on page 2?"), null);
});

test("six PDF pages reach the selected model as real source text, in order and without the previous TXT turn", async t => {
  const calls: string[] = [], pages: number[] = [];
  const old = "previous TXT private control";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, "sonne-gemma:latest");
    assert.equal(body.messages.length, 2);
    assert.ok(!JSON.stringify(body).includes(old));
    calls.push(body.messages[1].content);
    return new Response(JSON.stringify({ done: true, done_reason: "stop", message: { content: JSON.stringify({sections: []}) } }) + "\n");
  });
  const host = { request: async (method: string, args: { item: number; after: number; part: string }) => {
    if (method === "ollama_scheduler_acquire") return "lease";
    if (method !== "chat_file_read") return true;
    assert.equal(args.part, "page");
    if (args.after < 0) pages.push(args.item);
    const n = args.item;
    return { ...meta, rows: args.after < 0 ? [row(0, "text", "Заголовок", 40), row(1, "text", "сторінки", 40),
      row(2, "text", "DIGITAL-PDF-PAGE-" + n, 20), row(3, "text", "Control value: " + (1000+n), 10)] : [] };
  }};
  const id = randomUUID();
  const result = await runChat({ taskId: id, traceId: id, model: "sonne-gemma:latest", systemPrompt: "Analyze supplied evidence",
    targetedRetrieval: true, history: [{ role: "assistant", content: old }], prompt: pdfQuestion, imageSizes: [], thinking: false,
    report: [{ name: "01-digital-text.pdf", format: "pdf", pages: 6, images: 6 }] }, id, host as never, new AbortController().signal);
  assert.equal(result.status, "completed");
  assert.deepEqual(pages,[1,2,3,4,5,6]);
  assert.equal(calls.length,1);
  for (const n of pages) {
    assert.ok(calls[0]!.includes("Заголовок сторінки\nDIGITAL-PDF-PAGE-" + n));
    assert.ok(result.content.includes("### Сторінка " + n));
    assert.ok(result.content.includes("Control value: " + (1000+n)));
  }
});

test("DOCX report preserves the fifth occurrence even when the synthesizer omits images; absent evidence stays explicit", async () => {
  const doc = { name: "05-images.docx", format: "docx", pages: 0, images: 6 };
  const snapshots: string[] = [];
  const result = await assembleReport([doc], async (_source,part,item,after) => {
    const name = part === "image" ? "image" + (item+1) + ".png" : null;
    const evidence = part === "text" ? [row(0,"text","Документ із контрольними ілюстраціями")] :
      [row(4,"image_ocr","VISUAL-ASSET-0"+(item+1)), ...(item===2 ? [] : [row(13,"image_description","Неперевірений опис "+(item+1))])];
    // Force a continuation after every row.
    return { ...meta, name, rows: evidence.filter(r => r.ordinal > after).slice(0,1) };
  }, async () => "Висновок без переліку.", 700, async text => {snapshots.push(text);});
  assert.equal(result, snapshots.at(-1));
  for (let n=1;n<=6;n++) {
    assert.equal(result.split("### Зображення "+n+" із 6").length,2);
    assert.ok(result.includes("VISUAL-ASSET-0"+n));
  }
  const third = result.split("### Зображення 3")[1]!.split("### Зображення 4")[0]!;
  assert.ok(third.includes("OCR"));
  assert.ok(!third.includes("Неперевірений опис"));
});

test("budgeted batches cover 100 mixed PDF pages with separate OCR and page Vision provenance", async () => {
  const calls: string[] = [];
  const result = await assembleReport([{name:"mixed.pdf",format:"pdf",pages:100,images:0,rasterOccurrences:3}],
    async (_source, part, page) => {
      assert.equal(part,"page");
      return { ...meta, done:true, rows: [row(0,"text","PAGE-"+page+"-DIGITAL"),
        ...(page === 5 ? [row(1,"image_ocr","SCAN-005"),row(2,"image_description","OBS-005")] : [])] };
    }, async data => { calls.push(data); return JSON.stringify({sections:[]}); }, 240, async () => {});
  assert.ok(calls.length > 1 && calls.length < 100);
  for (let page=1;page<=100;page++) {
    assert.equal(calls.join("\n").split("PAGE-"+page+"-DIGITAL").length,2);
    assert.equal(result.split("### Сторінка "+page+"\n").length,2);
  }
  assert.match(result,/OCR\nSCAN-005/);
  assert.match(result,/Інтерпретація Vision\nOBS-005/);
  assert.doesNotMatch(result,/### Зображення/);
});

test("archive tree and member text share one generation and retain nested paths", async () => {
  const calls: string[] = [];
  await assembleReport([{name:"outer.zip",format:"zip",pages:0,images:0}],async (_s, part) => ({
    ...meta, done:true, rows: part === "tree" ? [row(0,"entry","empty/"),row(1,"entry","inner.zip!/data.txt")] :
      [{...row(0,"text","VALUE-701"),entryPath:"inner.zip!/data.txt"}],
  }),async data => { calls.push(data); return JSON.stringify({sections:[]}); },700,async () => {});
  assert.equal(calls.length,1);
  assert.match(calls[0]!,/empty\//);
  assert.match(calls[0]!,/inner\.zip!\/data\.txt · Цифровий текст\nVALUE-701/);
});

test("a scoped exact numeric follow-up reuses only the same revision; page counts bypass inference", async t => {
  let calls = 0, reads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    const message = {content:JSON.stringify({sections:[],answer:"73"})};
    return new Response(JSON.stringify({done:true,message})+"\n");
  });
  const host = {request:async (method: string) => {
    if (method === "ollama_scheduler_acquire") return "lease";
    if (method !== "chat_file_read") return true;
    reads++;
    return {...meta,done:true,rows:[row(0,"text","73")]};
  }};
  async function turn(prompt: string, ordinal: number) {
    const id = randomUUID();
    return runChat({taskId:id,traceId:id,model:"sonne-gemma:latest",thinking:false,systemPrompt:"Fixture",prompt,
      history:[],imageSizes:[],report:[{name:"file.pdf",format:"pdf",pages:1,images:0,revision:["chat","ref","version","doc",ordinal]}]},
      id,host as never,new AbortController().signal);
  }
  assert.equal((await turn("Скільки сторінок у цьому документі?", 0)).content, "file.pdf · Сторінок: 1");
  assert.equal(calls,0);
  await turn("Яке контрольне число?",0);
  await turn("Яке контрольне число?",0);
  assert.equal(calls,1);
  assert.equal(reads,1);
  await turn("Яке контрольне число?",1);
  assert.equal(calls,2);
});

test("three-document report binds quotes to source items and compares original field values", async () => {
  const sources = ["A","B","C"].map(name => ({ name, format:"txt", pages:0, images:0 }));
  const rows = ["Price: 8 USD", "Price: 9 USD", "Price: 8 EUR"];
  for (const sections of [
    [{id:"invented",quote:"Price: 8 USD",answer:"invented ID accepted"}],
    [{id:"d1-text-0",quote:"Price: 8 EUR",answer:"wrong document"}],
    [{id:"d2-text-0",quote:"Price: 9 USD",answer:"Price: 99 USD"}],
    [{id:"d3-text-0",quote:"8 EUR",answer:"8 EUR"}],
  ]) {
    const stats = {accepted:0,rejected:0,fallbacks:0};
    const report = await assembleReport(sources, async source => ({...meta,done:true,rows:[row(0,"text",rows[source]!)]}),
      async () => JSON.stringify({sections}), 700,async()=>{},true,true,1,stats);
    assert.ok(stats.rejected > 0);
    assert.equal(stats.accepted,0);
    assert.equal(stats.fallbacks,3);
    assert.doesNotMatch(report,/99 USD|invented ID|wrong document/);
    for (const [i,value] of rows.entries()) assert.ok(report.includes("## "+sources[i]!.name) && report.includes(value));
    assert.match(report,/Price — різні записи/);
    assert.match(report,/B · Зображень: 0\. · Текст документа — 9 USD/);
  }
});

test("shared routing keeps generic summaries and full comparisons ordered and permits focused questions", () => {
  for (const question of [pdfQuestion, docQuestion, "Summarize", "Compare these documents in full"]) {
    assert.equal(requiresOrderedReport(question),true);
  }
  for (const question of ["Compare prices", "Коли закінчується договір?", "What is on page 2?"]) {
    assert.equal(requiresOrderedReport(question),false);
  }
});

test("verified extract can answer a focused question without appending the rest of the page", async () => {
  const stats = {accepted:0,rejected:0,fallbacks:0};
  const report = await assembleReport([{name:"rate.txt",format:"txt",pages:0,images:0}],
    async()=>({...meta,done:true,rows:[row(0,"text","Other line\nRate: 4.75 EUR/kg")]}),
    async()=>JSON.stringify({sections:[{id:"d1-text-0",quote:"Rate: 4.75 EUR/kg"}]}),500,async()=>{},false,false,2,stats);
  assert.equal(stats.accepted,1);
  assert.match(report,/rate\.txt/);
  assert.match(report,/4\.75 EUR\/kg/);
  assert.doesNotMatch(report,/Other line/);
});

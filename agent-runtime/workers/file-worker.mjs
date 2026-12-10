import { Worker, isMainThread } from "node:worker_threads";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { extract, recognize } from "./extract.mjs";

// Only the protocol writer may use stdout.
const stdout = process.stdout;
console.log = console.info = console.warn = console.debug = () => {};
async function send(frame) {
  const line = JSON.stringify(frame) + "\n";
  if (Buffer.byteLength(line) > 4 * 1024 * 1024) throw new Error("File batch exceeds IPC limit");
  if (!stdout.write(line)) await once(stdout, "drain");
}
// Keep parent-pipe lifetime observable while a parser is blocked in synchronous
// Office/PDF code. A vanished Rust process cannot leave a standalone OCR job.
async function supervise() {
  const parser = new Worker(new URL(import.meta.url), { stdin: true, stdout: true, stderr: true });
  const exited = once(parser, "exit");
  parser.stdout.pipe(stdout, { end: false });
  parser.stderr.resume();
  let shutdown = false;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const relay = async () => {
    for await (const line of input) {
      if (line === '{"kind":"shutdown"}') {
        shutdown = true;
        parser.stdin.end();
        return;
      }
      if (!parser.stdin.write(line + "\n")) await once(parser.stdin, "drain");
    }
    if (!shutdown) process.kill(process.pid, "SIGKILL");
  };
  // A parser can exit with an error before the parent closes stdin. Always
  // let its response drain, and close the reader so the relay also settles.
  const forwarding = relay();
  try {
    const [code] = await Promise.race([
      exited,
      forwarding.then(() => exited),
    ]);
    process.exitCode = code;
  } finally {
    shutdown = true;
    input.close();
    process.stdin.destroy();
    await parser.terminate();
  }
}

async function processJobs() {
  const ocr = {};
  try {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const input = lines[Symbol.asyncIterator]();
    while (true) {
      const next = await input.next();
      if (next.done) break;
      const job = JSON.parse(next.value);
      let count = job.startOrdinal ?? 0;
      let batch = [];
      let bytes = 0;
      async function publish(unit) {
        const ordinal = count++;
        if (ordinal < job.checkpoint) {
          if (unit.asset?.slot) await unlink(join(job.scratch, unit.asset.slot));
          return;
        }
        const record = { ...unit, ordinal, locator: { ...unit.locator, ...job.entry } };
        const size = Buffer.byteLength(JSON.stringify(record)) + 1;
        if (bytes + size > 512 * 1024 || batch.length === 128) await flush();
        batch.push(record);
        bytes += size;
        if (unit.asset?.slot || unit.locator.role === "page-end") await flush();
      }
      async function flush() {
        if (!batch.length) return;
        const through = batch.at(-1).ordinal;
        await send({ kind: "batch", units: batch });
        const reply = await input.next();
        if (reply.done) throw new Error("Missing batch acknowledgement");
        const ack = JSON.parse(reply.value);
        if (ack.kind !== "ack" || ack.through !== through) throw new Error("Invalid batch acknowledgement");
        batch = [];
        bytes = 0;
      }
      if (job.stage === "ocr") {
        count = job.checkpoint;
        // Input is streamed by Rust, one scoped asset at a time.
        try {
          const text = await recognize(job.source, job.languageDir, ocr);
          await publish({ text, locator: { assetId: job.assetId } });
        } catch {
          await publish({ status: "failed", locator: { assetId: job.assetId, reason: "local OCR failed" } });
        }
      } else {
        if (job.entry) {
          if (job.kind) {
            for await (const unit of extract(job)) await publish(unit);
          }
          await publish({ locator: { role: "entry-end" }, status: job.incomplete ? "unsupported" : "completed" });
        } else {
          for await (const unit of extract(job)) await publish(unit);
        }
      }
      await flush();
      await send({ kind: "end", expected: count });
    }
  } catch (error) {
    await send({ kind: "error", reason: error.name === "PasswordException" ? "Password-protected document" : "Local parser failed or exceeded its limits" });
    process.exitCode = 1;
  } finally { await ocr.worker?.terminate(); }
}

if (isMainThread) await supervise();
else await processJobs();

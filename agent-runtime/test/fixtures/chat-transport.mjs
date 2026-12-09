// Loaded only into the child spawned by the native integration test.
import { appendFileSync } from "node:fs";
globalThis.fetch = async (input, init) => {
  if (String(input) !== "http://127.0.0.1:11434/api/chat") throw new Error("Unexpected fixture endpoint");
  const request = JSON.parse(init.body);
  const prompt = request.messages.at(-1).content;
  appendFileSync("inferences.ndjson", JSON.stringify({ model: request.model, think: request.think, prompt }) + "\n");
  const frame = (content, done) => Buffer.from(JSON.stringify({ message: { content }, done }) + "\n");
  return new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(frame("Частина", false));
      if (prompt === "hang") {
        init.signal.addEventListener("abort", () => stream.error(init.signal.reason), { once: true });
      } else {
        stream.enqueue(frame(" відповіді", true));
        stream.close();
      }
    },
  }));
};

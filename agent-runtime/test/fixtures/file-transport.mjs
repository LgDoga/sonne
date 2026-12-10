// Native file integration fixture. Only local synthetic embedding and file-report responses.
import { appendFileSync } from "node:fs";
globalThis.fetch = async (input, init) => {
  const request = JSON.parse(init.body);
  if (String(input) === "http://127.0.0.1:11434/api/chat" && request.stream === true) {
    if (request.model !== "sonne-gemma:latest" || request.messages.length !== 2) throw new Error("Invalid scoped report request");
    const data = request.messages[1].content;
    const pages = [...data.matchAll(/DIGITAL-PDF-PAGE (\d+)/g)].map(match => match[1]);
    appendFileSync("report-inferences.log", pages.join(",") + "\n");
    return new Response(JSON.stringify({ done: true, done_reason: "stop", message: { content: JSON.stringify({sections: []}) } }) + "\n");
  }
  if (String(input) !== "http://127.0.0.1:11434/api/embed") throw new Error("Unexpected file fixture endpoint");
  if (request.model !== "nomic-embed-text:latest" || request.input.length !== 1) throw new Error("Invalid embedding request");
  appendFileSync("file-inferences.log", "embed\n");
  return Response.json({ embeddings: [Array(768).fill(0.125)] });
};

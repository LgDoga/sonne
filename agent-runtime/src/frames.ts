// Framing is byte-bounded even when a peer never sends a newline.
export async function* readLines(source: AsyncIterable<Uint8Array>, limit: number) {
  let parts: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of source) {
    const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let start = 0;
    while (start < buffer.length) {
      const newline = buffer.indexOf(10, start);
      const end = newline < 0 ? buffer.length : newline;
      const part = buffer.subarray(start, end);
      bytes += part.length;
      if (bytes > limit) throw new Error("IPC or model frame exceeds the byte limit.");
      parts.push(part);
      if (newline < 0) break;
      yield Buffer.concat(parts, bytes).toString("utf8");
      parts = [];
      bytes = 0;
      start = end + 1;
    }
  }
  if (bytes) throw new Error("Stream closed with an incomplete frame.");
}

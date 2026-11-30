const MAGIC = new Uint8Array([0x53, 0x4e, 0x44, 0x41]); // SNDA
const PREFIX_BYTES = 8;
const MAX_ASSETS = 1_000;
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_HEADER_BYTES = 64 * 1024 * 1024;

type BinaryAsset = { data: Uint8Array; [key: string]: unknown };

/** Frame JSON metadata and raw asset bytes for Tauri's raw IPC request body. */
export function encodeExtractedDocumentBinaryPayload<T extends { assets: BinaryAsset[] }>(input: T): Uint8Array {
  if (!Array.isArray(input.assets) || input.assets.length > MAX_ASSETS) throw new Error("Document asset count exceeds 1,000.");
  const lengths: number[] = [];
  let total = 0;
  const assets = input.assets.map((asset, index) => {
    if (!(asset.data instanceof Uint8Array)) throw new Error(`Asset ${index + 1} is not binary data.`);
    const length = asset.data.byteLength;
    if (!length || length > MAX_ASSET_BYTES) throw new Error(`Asset ${index + 1} has an invalid size.`);
    total += length;
    if (!Number.isSafeInteger(total) || total > MAX_TOTAL_ASSET_BYTES) throw new Error("Document assets exceed 64 MiB.");
    lengths.push(length);
    const { data: _data, ...metadata } = asset;
    return metadata;
  });
  const header = new TextEncoder().encode(JSON.stringify({ input: { ...input, assets }, assetByteLengths: lengths }));
  if (!header.length || header.length > MAX_HEADER_BYTES) throw new Error("Document IPC header exceeds 64 MiB.");
  const payload = new Uint8Array(PREFIX_BYTES + header.length + total);
  payload.set(MAGIC, 0);
  new DataView(payload.buffer).setUint32(4, header.length, false);
  payload.set(header, PREFIX_BYTES);
  let offset = PREFIX_BYTES + header.length;
  for (const asset of input.assets) { payload.set(asset.data, offset); offset += asset.data.byteLength; }
  return payload;
}

import fs from "node:fs";
import path from "node:path";
import { getStore } from "@netlify/blobs";
import type { EncryptionMetadata } from "../types";
import { ensureDataDirs, type WrappedEnvelope } from "./vault";

const STORE_NAME = "kagoj-vault";

export function isNetlifyBlobsAvailable(): boolean {
  return Boolean(
    process.env.NETLIFY === "true" ||
      process.env.NETLIFY_BLOBS_CONTEXT ||
      process.env.SITE_ID
  );
}

export interface StoredBlobRecord {
  envelope: WrappedEnvelope;
  mimeType: string;
  fileName: string;
  encryption: EncryptionMetadata;
}

export async function putEncryptedFileToBlobs(
  docId: string,
  ciphertext: Buffer,
  meta: StoredBlobRecord
): Promise<boolean> {
  if (!isNetlifyBlobsAvailable()) return false;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    await Promise.all([
      store.set(`blobs/${docId}.enc`, new Uint8Array(ciphertext).buffer),
      store.setJSON(`meta/${docId}.json`, meta),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function getEncryptedFileFromBlobs(docId: string): Promise<{
  ciphertext: Buffer;
  meta: StoredBlobRecord;
} | null> {
  if (!isNetlifyBlobsAvailable()) return null;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const [arrayBuf, meta] = await Promise.all([
      store.get(`blobs/${docId}.enc`, {
        type: "arrayBuffer",
        consistency: "strong",
      }),
      store.get(`meta/${docId}.json`, {
        type: "json",
        consistency: "strong",
      }) as Promise<StoredBlobRecord | null>,
    ]);
    if (!arrayBuf || !meta) return null;
    return {
      ciphertext: Buffer.from(arrayBuf),
      meta,
    };
  } catch {
    return null;
  }
}

export async function deleteEncryptedFileFromBlobs(
  docId: string
): Promise<void> {
  if (!isNetlifyBlobsAvailable()) return;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    await Promise.all([
      store.delete(`blobs/${docId}.enc`),
      store.delete(`meta/${docId}.json`),
    ]);
  } catch {
    // ignore cleanup errors
  }
}

function getLocalChunksDir(uploadId: string): string {
  const { dataDir } = ensureDataDirs();
  const safeId = uploadId.replace(/[^a-zA-Z0-9_-]/g, "");
  const dir = path.join(dataDir, "chunks", safeId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

export async function putUploadChunk(
  uploadId: string,
  chunkIndex: number,
  data: Buffer
): Promise<void> {
  const safeId = uploadId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (isNetlifyBlobsAvailable()) {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    await store.set(
      `uploads/${safeId}/chunk-${chunkIndex}`,
      new Uint8Array(data).buffer
    );
    return;
  }
  const dir = getLocalChunksDir(safeId);
  fs.writeFileSync(path.join(dir, `chunk-${chunkIndex}.bin`), data, {
    mode: 0o600,
  });
}

export async function reassembleUploadChunks(
  uploadId: string,
  totalChunks: number
): Promise<Buffer> {
  const safeId = uploadId.replace(/[^a-zA-Z0-9_-]/g, "");
  const buffers: Buffer[] = [];

  if (isNetlifyBlobsAvailable()) {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    for (let i = 0; i < totalChunks; i++) {
      const arrayBuf = await store.get(`uploads/${safeId}/chunk-${i}`, {
        type: "arrayBuffer",
        consistency: "strong",
      });
      if (!arrayBuf) {
        throw new Error(
          `Missing upload chunk ${i + 1} of ${totalChunks}. Please retry the upload.`
        );
      }
      buffers.push(Buffer.from(arrayBuf));
    }
    // Best-effort cleanup of temporary chunks
    await Promise.all(
      Array.from({ length: totalChunks }, (_, i) =>
        store.delete(`uploads/${safeId}/chunk-${i}`).catch(() => {})
      )
    );
    return Buffer.concat(buffers);
  }

  const dir = getLocalChunksDir(safeId);
  for (let i = 0; i < totalChunks; i++) {
    const chunkPath = path.join(dir, `chunk-${i}.bin`);
    if (!fs.existsSync(chunkPath)) {
      throw new Error(
        `Missing upload chunk ${i + 1} of ${totalChunks}. Please retry the upload.`
      );
    }
    buffers.push(fs.readFileSync(chunkPath));
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
  return Buffer.concat(buffers);
}

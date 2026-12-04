import { getStore } from "@netlify/blobs";
import type { EncryptionMetadata } from "../types";
import type { WrappedEnvelope } from "./vault";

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

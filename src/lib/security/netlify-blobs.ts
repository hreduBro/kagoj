import fs from "node:fs";
import path from "node:path";
import { getStore } from "@netlify/blobs";
import type {
  AuditLogRecord,
  BatchRecord,
  DocumentRecord,
  EncryptionMetadata,
  ExtractionResult,
} from "../types";
import {
  decryptJson,
  encryptJson,
  ensureDataDirs,
  type WrappedEnvelope,
} from "./vault";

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
      store.delete(`records/docs/${docId}.json`),
    ]);
  } catch {
    // ignore cleanup errors
  }
}

interface StoredDocumentRecord extends Omit<DocumentRecord, "extraction"> {
  extractionEncrypted: string | null;
}

function hydrateStoredDoc(raw: StoredDocumentRecord): DocumentRecord {
  let extraction: ExtractionResult | null = null;
  if (raw.extractionEncrypted) {
    try {
      extraction = decryptJson<ExtractionResult>(raw.extractionEncrypted);
    } catch {
      extraction = null;
    }
  }
  const { extractionEncrypted: _ignored, ...rest } = raw;
  void _ignored;
  return {
    ...rest,
    extraction,
  };
}

export async function persistDocumentToBlobs(
  doc: DocumentRecord
): Promise<void> {
  if (!isNetlifyBlobsAvailable()) return;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const { extraction, ...rest } = doc;
    const payload: StoredDocumentRecord = {
      ...rest,
      extractionEncrypted: extraction ? encryptJson(extraction) : null,
    };
    await store.setJSON(`records/docs/${doc.id}.json`, payload);
  } catch {
    // non-fatal
  }
}

export async function getDocumentFromBlobs(
  docId: string
): Promise<DocumentRecord | null> {
  if (!isNetlifyBlobsAvailable()) return null;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const raw = (await store.get(`records/docs/${docId}.json`, {
      type: "json",
      consistency: "strong",
    })) as StoredDocumentRecord | null;
    if (!raw) return null;
    return hydrateStoredDoc(raw);
  } catch {
    return null;
  }
}

export async function listDocumentsFromBlobs(opts?: {
  limit?: number;
  batchId?: string;
  documentType?: string;
  search?: string;
}): Promise<DocumentRecord[]> {
  if (!isNetlifyBlobsAvailable()) return [];
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const { blobs } = await store.list({ prefix: "records/docs/" });
    const records = await Promise.all(
      blobs.map(async (b) => {
        const raw = (await store.get(b.key, {
          type: "json",
          consistency: "strong",
        })) as StoredDocumentRecord | null;
        return raw ? hydrateStoredDoc(raw) : null;
      })
    );

    let docs = records.filter((d): d is DocumentRecord => d !== null);
    if (opts?.batchId) {
      docs = docs.filter((d) => d.batchId === opts.batchId);
    }
    if (opts?.documentType && opts.documentType !== "all") {
      docs = docs.filter((d) => d.documentType === opts.documentType);
    }
    if (opts?.search?.trim()) {
      const q = opts.search.trim().toLowerCase();
      docs = docs.filter(
        (d) =>
          d.fileName.toLowerCase().includes(q) ||
          (d.extraction?.title || "").toLowerCase().includes(q) ||
          d.detectedLanguages.join(" ").toLowerCase().includes(q)
      );
    }

    docs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const limit = Math.min(opts?.limit ?? 100, 500);
    return docs.slice(0, limit);
  } catch {
    return [];
  }
}

export async function persistBatchToBlobs(batch: BatchRecord): Promise<void> {
  if (!isNetlifyBlobsAvailable()) return;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const { documents: _docs, ...meta } = batch;
    void _docs;
    await store.setJSON(`records/batches/${batch.id}.json`, meta);
  } catch {
    // non-fatal
  }
}

export async function getBatchFromBlobs(
  batchId: string,
  includeDocuments = true
): Promise<BatchRecord | null> {
  if (!isNetlifyBlobsAvailable()) return null;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const meta = (await store.get(`records/batches/${batchId}.json`, {
      type: "json",
      consistency: "strong",
    })) as Omit<BatchRecord, "documents"> | null;
    if (!meta) return null;

    if (!includeDocuments) {
      return meta;
    }

    const docs = await listDocumentsFromBlobs({ batchId, limit: 200 });
    const completedFiles = docs.filter((d) => d.status === "completed").length;
    const failedFiles = docs.filter((d) => d.status === "failed").length;
    const totalFiles = Math.max(meta.totalFiles, docs.length);
    let status = meta.status;
    if (docs.length > 0 && completedFiles + failedFiles >= totalFiles) {
      status =
        failedFiles === totalFiles
          ? "failed"
          : failedFiles > 0
            ? "completed_with_errors"
            : "completed";
    }

    return {
      ...meta,
      totalFiles,
      completedFiles,
      failedFiles,
      status,
      documents: docs,
    };
  } catch {
    return null;
  }
}

export async function listBatchesFromBlobs(
  limit = 50
): Promise<BatchRecord[]> {
  if (!isNetlifyBlobsAvailable()) return [];
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const { blobs } = await store.list({ prefix: "records/batches/" });
    const batches = await Promise.all(
      blobs.map(async (b) => {
        return (await store.get(b.key, {
          type: "json",
          consistency: "strong",
        })) as BatchRecord | null;
      })
    );
    const valid = batches.filter((b): b is BatchRecord => b !== null);
    valid.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return valid.slice(0, limit);
  } catch {
    return [];
  }
}

export async function persistAuditLogToBlobs(
  log: AuditLogRecord
): Promise<void> {
  if (!isNetlifyBlobsAvailable()) return;
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    await store.setJSON(`records/audit/${log.createdAt}_${log.id}.json`, log);
  } catch {
    // non-fatal
  }
}

export async function listAuditLogsFromBlobs(
  limit = 60
): Promise<AuditLogRecord[]> {
  if (!isNetlifyBlobsAvailable()) return [];
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const { blobs } = await store.list({ prefix: "records/audit/" });
    const sorted = [...blobs]
      .sort((a, b) => b.key.localeCompare(a.key))
      .slice(0, limit);
    const logs = await Promise.all(
      sorted.map(async (b) => {
        return (await store.get(b.key, {
          type: "json",
          consistency: "strong",
        })) as AuditLogRecord | null;
      })
    );
    return logs.filter((l): l is AuditLogRecord => l !== null);
  } catch {
    return [];
  }
}

export async function getDashboardMetricsFromBlobs() {
  const [docs, batches] = await Promise.all([
    listDocumentsFromBlobs({ limit: 500 }),
    listBatchesFromBlobs(200),
  ]);
  const completedDocs = docs.filter((d) => d.status === "completed");
  const verifiedDocs = docs.filter((d) => d.verified);
  const confidences = completedDocs
    .map((d) => d.overallConfidence)
    .filter((c): c is number => typeof c === "number");
  const avgConfidence =
    confidences.length > 0
      ? confidences.reduce((a, b) => a + b, 0) / confidences.length
      : 0;
  return {
    totalDocuments: docs.length,
    completedDocuments: completedDocs.length,
    verifiedDocuments: verifiedDocs.length,
    avgConfidence,
    totalBatches: batches.length,
    activeApiKeys: 0,
  };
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

import {
  getDocumentById,
  createBatchRecord,
  createDocumentRecord,
  getBatchById,
  getDocumentBlobEnvelope,
  newId,
  recomputeBatchProgress,
  recordAuditLog,
  saveDocumentExtraction,
  updateDocumentStatus,
} from "../db/store";
import { extractDocumentData } from "../extraction/engine";
import {
  applyPiiRedaction,
  getVaultStatus,
  readEncryptedBlob,
  sha256Hex,
  writeEncryptedBlob,
} from "../security/vault";
import {
  isNetlifyBlobsAvailable,
  persistAuditLogToBlobs,
  persistBatchToBlobs,
  persistDocumentToBlobs,
  putEncryptedFileToBlobs,
} from "../security/netlify-blobs";
import type { BatchRecord, DocumentRecord, EncryptionMetadata } from "../types";

export interface IngestFileInput {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  documentTypeHint?: string | null;
  languageHint?: string | null;
  zeroRetention?: boolean;
  piiRedacted?: boolean;
  clientSideEncrypted?: boolean;
  actor: string;
  batchId?: string | null;
}

const ALLOWED_MIME_PREFIXES = [
  "image/",
  "application/pdf",
  "text/plain",
];

export function validateUploadFile(mimeType: string, size: number): string | null {
  if (size === 0) return "Uploaded file is empty.";
  if (size > 25 * 1024 * 1024) {
    return "File exceeds 25 MB maximum size limit.";
  }
  const normalized = (mimeType || "").toLowerCase();
  const allowed = ALLOWED_MIME_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix)
  );
  if (!allowed) {
    return `Unsupported file type "${mimeType}". Please upload an Image (PNG, JPG, WEBP, SVG) or PDF.`;
  }
  return null;
}

export async function ingestAndExtractSingle(
  input: IngestFileInput
): Promise<DocumentRecord> {
  const docId = newId("doc");
  const vault = getVaultStatus();
  const zeroRetention = Boolean(input.zeroRetention);
  const piiRedacted = Boolean(input.piiRedacted);
  const clientSideEncrypted = Boolean(input.clientSideEncrypted);

  let blobEnvelope = null;
  let sealedCiphertext: Buffer | null = null;
  let contentSha256 = sha256Hex(input.buffer);

  if (!zeroRetention) {
    const sealed = writeEncryptedBlob(docId, input.buffer);
    blobEnvelope = sealed.envelope;
    sealedCiphertext = sealed.ciphertext;
    contentSha256 = sealed.contentSha256;
  }

  const encryptionMeta: EncryptionMetadata = {
    algorithm: "AES-256-GCM",
    keyWrapping: "KEK-AES-256-GCM-ENVELOPE",
    keyFingerprint: vault.keyFingerprint,
    contentSha256,
    encryptedAt: new Date().toISOString(),
    zeroRetention,
    fileShredded: zeroRetention,
    piiRedacted,
    clientSideEncrypted,
  };

  if (!zeroRetention && sealedCiphertext && blobEnvelope) {
    await putEncryptedFileToBlobs(docId, sealedCiphertext, {
      envelope: blobEnvelope,
      mimeType: input.mimeType,
      fileName: input.fileName,
      encryption: encryptionMeta,
    });
  }

  createDocumentRecord({
    id: docId,
    batchId: input.batchId ?? null,
    fileName: input.fileName,
    mimeType: input.mimeType,
    fileSize: input.buffer.length,
    status: "extracting",
    blobEnvelope,
    encryption: encryptionMeta,
  });

  try {
    let extraction = await extractDocumentData({
      buffer: input.buffer,
      mimeType: input.mimeType,
      fileName: input.fileName,
      documentTypeHint: input.documentTypeHint,
      languageHint: input.languageHint,
    });

    if (piiRedacted) {
      extraction = applyPiiRedaction(extraction);
    }

    const saved = saveDocumentExtraction(docId, extraction);
    if (saved) {
      await persistDocumentToBlobs(saved);
    }

    const log = recordAuditLog({
      action: zeroRetention
        ? "document.extract_zero_retention"
        : "document.extract_encrypted",
      actor: input.actor,
      resourceType: "document",
      resourceId: docId,
      encryptionStatus: zeroRetention
        ? "SHREDDED_IN_MEMORY + AES-256-GCM_RESULT"
        : `AES-256-GCM (KEK:${vault.keyFingerprint})`,
      metadata: {
        fileName: input.fileName,
        documentType: extraction.documentType,
        provider: extraction.provider,
        piiRedacted,
        batchId: input.batchId ?? null,
      },
    });
    await persistAuditLogToBlobs(log);

    return saved!;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Document extraction failed.";
    updateDocumentStatus(docId, "failed", message);
    const failedDoc = getDocumentById(docId);
    if (failedDoc) {
      await persistDocumentToBlobs(failedDoc);
    }
    const log = recordAuditLog({
      action: "document.extract_failed",
      actor: input.actor,
      resourceType: "document",
      resourceId: docId,
      encryptionStatus: `AES-256-GCM (KEK:${vault.keyFingerprint})`,
      metadata: { fileName: input.fileName, error: message },
    });
    await persistAuditLogToBlobs(log);
    throw err;
  }
}

export interface BatchFileItem {
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}

export async function enqueueBatchJob(input: {
  name: string;
  files: BatchFileItem[];
  zeroRetention: boolean;
  piiRedacted: boolean;
  documentTypeHint?: string | null;
  languageHint?: string | null;
  webhookUrl?: string | null;
  actor: string;
}): Promise<BatchRecord> {
  const batchId = newId("bat");
  const vault = getVaultStatus();

  const createdBatch = createBatchRecord({
    id: batchId,
    name: input.name,
    totalFiles: input.files.length,
    zeroRetention: input.zeroRetention,
    piiRedacted: input.piiRedacted,
    documentTypeHint: input.documentTypeHint,
    languageHint: input.languageHint,
    webhookUrl: input.webhookUrl,
  });
  await persistBatchToBlobs(createdBatch);

  // Pre-create all document rows immediately so clients can poll per-file status
  const workItems = await Promise.all(
    input.files.map(async (file) => {
      const docId = newId("doc");
      let blobEnvelope = null;
      let sealedCiphertext: Buffer | null = null;
      let contentSha256 = sha256Hex(file.buffer);

      if (!input.zeroRetention) {
        const sealed = writeEncryptedBlob(docId, file.buffer);
        blobEnvelope = sealed.envelope;
        sealedCiphertext = sealed.ciphertext;
        contentSha256 = sealed.contentSha256;
      }

      const encMeta: EncryptionMetadata = {
        algorithm: "AES-256-GCM",
        keyWrapping: "KEK-AES-256-GCM-ENVELOPE",
        keyFingerprint: vault.keyFingerprint,
        contentSha256,
        encryptedAt: new Date().toISOString(),
        zeroRetention: input.zeroRetention,
        fileShredded: input.zeroRetention,
        piiRedacted: input.piiRedacted,
        clientSideEncrypted: false,
      };

      if (!input.zeroRetention && sealedCiphertext && blobEnvelope) {
        await putEncryptedFileToBlobs(docId, sealedCiphertext, {
          envelope: blobEnvelope,
          mimeType: file.mimeType,
          fileName: file.fileName,
          encryption: encMeta,
        });
      }

      const createdDoc = createDocumentRecord({
        id: docId,
        batchId,
        fileName: file.fileName,
        mimeType: file.mimeType,
        fileSize: file.buffer.length,
        status: "queued",
        blobEnvelope,
        encryption: encMeta,
      });
      await persistDocumentToBlobs(createdDoc);

      return {
        docId,
        fileName: file.fileName,
        mimeType: file.mimeType,
        buffer: file.buffer,
      };
    })
  );

  const createdLog = recordAuditLog({
    action: "batch.created",
    actor: input.actor,
    resourceType: "batch",
    resourceId: batchId,
    encryptionStatus: input.zeroRetention
      ? "ZERO_RETENTION_PIPELINE"
      : `AES-256-GCM (KEK:${vault.keyFingerprint})`,
    metadata: {
      name: input.name,
      totalFiles: input.files.length,
      piiRedacted: input.piiRedacted,
    },
  });
  await persistAuditLogToBlobs(createdLog);

  const concurrency = Math.max(
    1,
    Math.min(6, Number(process.env.KAGOJ_BATCH_CONCURRENCY || 3))
  );

  const poolPromise = runBatchWorkerPool({
    batchId,
    workItems,
    concurrency,
    documentTypeHint: input.documentTypeHint,
    languageHint: input.languageHint,
    piiRedacted: input.piiRedacted,
    webhookUrl: input.webhookUrl,
    actor: input.actor,
  });

  // On serverless (Netlify), await completion before the Lambda container freezes
  if (isNetlifyBlobsAvailable()) {
    await poolPromise;
  } else {
    void poolPromise;
  }

  return getBatchById(batchId, true)!;
}

async function runBatchWorkerPool(params: {
  batchId: string;
  workItems: Array<{
    docId: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  }>;
  concurrency: number;
  documentTypeHint?: string | null;
  languageHint?: string | null;
  piiRedacted: boolean;
  webhookUrl?: string | null;
  actor: string;
}) {
  let cursor = 0;

  async function worker() {
    while (cursor < params.workItems.length) {
      const idx = cursor++;
      const item = params.workItems[idx];
      updateDocumentStatus(item.docId, "extracting");
      recomputeBatchProgress(params.batchId);

      try {
        let extraction = await extractDocumentData({
          buffer: item.buffer,
          mimeType: item.mimeType,
          fileName: item.fileName,
          documentTypeHint: params.documentTypeHint,
          languageHint: params.languageHint,
        });

        if (params.piiRedacted) {
          extraction = applyPiiRedaction(extraction);
        }

        const savedDoc = saveDocumentExtraction(item.docId, extraction);
        if (savedDoc) {
          await persistDocumentToBlobs(savedDoc);
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Batch item extraction failed.";
        updateDocumentStatus(item.docId, "failed", msg);
        const failedDoc = getDocumentById(item.docId);
        if (failedDoc) {
          await persistDocumentToBlobs(failedDoc);
        }
      } finally {
        const updatedBatch = recomputeBatchProgress(params.batchId);
        if (updatedBatch) {
          await persistBatchToBlobs(updatedBatch);
        }
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(params.concurrency, params.workItems.length) },
    () => worker()
  );
  await Promise.all(workers);

  const finalBatch = recomputeBatchProgress(params.batchId);
  if (finalBatch) {
    await persistBatchToBlobs(finalBatch);
  }
  const completedLog = recordAuditLog({
    action: "batch.completed",
    actor: params.actor,
    resourceType: "batch",
    resourceId: params.batchId,
    encryptionStatus: "AES-256-GCM_SEALED",
    metadata: {
      status: finalBatch?.status,
      completedFiles: finalBatch?.completedFiles,
      failedFiles: finalBatch?.failedFiles,
    },
  });
  await persistAuditLogToBlobs(completedLog);

  if (params.webhookUrl && finalBatch) {
    try {
      await fetch(params.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Kagoj-Event": "batch.completed" },
        body: JSON.stringify({
          event: "batch.completed",
          batchId: finalBatch.id,
          status: finalBatch.status,
          completedFiles: finalBatch.completedFiles,
          failedFiles: finalBatch.failedFiles,
        }),
      });
    } catch {
      // Webhook delivery failure should not crash the worker
    }
  }
}

export async function retryFailedBatchItems(
  batchId: string,
  actor: string
): Promise<BatchRecord | null> {
  const batch = getBatchById(batchId, true);
  if (!batch || !batch.documents) return null;

  const failedDocs = batch.documents.filter((d) => d.status === "failed");
  const retryable: Array<{
    docId: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  }> = [];

  for (const doc of failedDocs) {
    const blobInfo = getDocumentBlobEnvelope(doc.id);
    if (!blobInfo?.envelope) continue;
    const buffer = readEncryptedBlob(doc.id, blobInfo.envelope);
    if (!buffer) continue;
    updateDocumentStatus(doc.id, "queued", null);
    retryable.push({
      docId: doc.id,
      fileName: doc.fileName,
      mimeType: doc.mimeType,
      buffer,
    });
  }

  if (retryable.length > 0) {
    recomputeBatchProgress(batchId);
    void runBatchWorkerPool({
      batchId,
      workItems: retryable,
      concurrency: 2,
      documentTypeHint: batch.documentTypeHint,
      languageHint: batch.languageHint,
      piiRedacted: batch.piiRedacted,
      webhookUrl: batch.webhookUrl,
      actor,
    });
  }

  return getBatchById(batchId, true);
}

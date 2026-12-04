import { NextRequest, NextResponse } from "next/server";
import {
  createDocumentRecord,
  newId,
  recordAuditLog,
  saveDocumentExtraction,
} from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import {
  persistAuditLogToBlobs,
  persistDocumentToBlobs,
  putEncryptedFileToBlobs,
  reassembleUploadChunks,
} from "@/lib/security/netlify-blobs";
import {
  applyPiiRedaction,
  getVaultStatus,
  sha256Hex,
  writeEncryptedBlob,
} from "@/lib/security/vault";
import type { EncryptionMetadata, ExtractionResult } from "@/lib/types";

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      fileName?: string;
      mimeType?: string;
      fileSize?: number;
      contentSha256?: string;
      uploadId?: string;
      totalChunks?: number;
      zeroRetention?: boolean;
      piiRedacted?: boolean;
      clientSideEncrypted?: boolean;
      extraction?: ExtractionResult;
    };

    if (!body.extraction) {
      return NextResponse.json(
        { error: 'Missing "extraction" payload.' },
        { status: 400 }
      );
    }

    const docId = newId("doc");
    const vault = getVaultStatus();
    const fileName = body.fileName || "document.pdf";
    const mimeType = body.mimeType || "application/pdf";
    const zeroRetention = Boolean(body.zeroRetention);
    const piiRedacted = Boolean(body.piiRedacted);
    const clientSideEncrypted = Boolean(body.clientSideEncrypted);

    let fileBuffer: Buffer | null = null;
    if (body.uploadId && body.totalChunks) {
      fileBuffer = await reassembleUploadChunks(
        body.uploadId,
        Number(body.totalChunks)
      );
    }

    let blobEnvelope = null;
    let sealedCiphertext: Buffer | null = null;
    let contentSha256 =
      body.contentSha256 ||
      (fileBuffer ? sha256Hex(fileBuffer) : sha256Hex(JSON.stringify(body.extraction)));

    if (!zeroRetention && fileBuffer) {
      const sealed = writeEncryptedBlob(docId, fileBuffer);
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
      fileShredded: zeroRetention || !fileBuffer,
      piiRedacted,
      clientSideEncrypted,
    };

    if (!zeroRetention && sealedCiphertext && blobEnvelope) {
      await putEncryptedFileToBlobs(docId, sealedCiphertext, {
        envelope: blobEnvelope,
        mimeType,
        fileName,
        encryption: encryptionMeta,
      });
    }

    createDocumentRecord({
      id: docId,
      batchId: null,
      fileName,
      mimeType,
      fileSize: fileBuffer ? fileBuffer.length : Number(body.fileSize || 0),
      status: "extracting",
      blobEnvelope,
      encryption: encryptionMeta,
    });

    const finalExtraction = piiRedacted
      ? applyPiiRedaction(body.extraction)
      : body.extraction;

    const saved = saveDocumentExtraction(docId, finalExtraction);
    if (saved) {
      await persistDocumentToBlobs(saved);
    }

    const log = recordAuditLog({
      action: zeroRetention
        ? "document.extract_zero_retention"
        : "document.extract_encrypted",
      actor: auth.actor,
      resourceType: "document",
      resourceId: docId,
      encryptionStatus: zeroRetention
        ? "SHREDDED_IN_MEMORY + AES-256-GCM_RESULT"
        : `AES-256-GCM (KEK:${vault.keyFingerprint})`,
      metadata: {
        fileName,
        documentType: finalExtraction.documentType,
        provider: finalExtraction.provider,
        piiRedacted,
        mode: "page_by_page_pdf",
      },
    });
    await persistAuditLogToBlobs(log);

    return NextResponse.json({ document: saved }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to finalize extraction.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

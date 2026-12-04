import { NextRequest, NextResponse } from "next/server";
import {
  deleteDocumentRecord,
  getDocumentById,
  recordAuditLog,
  saveDocumentExtraction,
} from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import {
  deleteEncryptedFileFromBlobs,
  getDocumentFromBlobs,
  isNetlifyBlobsAvailable,
  persistAuditLogToBlobs,
  persistDocumentToBlobs,
} from "@/lib/security/netlify-blobs";
import type { ExtractionResult } from "@/lib/types";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  let document = isNetlifyBlobsAvailable()
    ? await getDocumentFromBlobs(id)
    : getDocumentById(id);
  if (!document) {
    document = getDocumentById(id);
  }
  if (!document) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  return NextResponse.json({ document });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  let existing = isNetlifyBlobsAvailable()
    ? await getDocumentFromBlobs(id)
    : getDocumentById(id);
  if (!existing) {
    existing = getDocumentById(id);
  }
  if (!existing || !existing.extraction) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const body = (await request.json()) as {
    extraction?: Partial<ExtractionResult>;
    verified?: boolean;
  };

  const merged: ExtractionResult = {
    ...existing.extraction,
    ...(body.extraction || {}),
  };

  const localUpdated = saveDocumentExtraction(id, merged, {
    verified: body.verified ?? true,
  });

  const updated = localUpdated ?? {
    ...existing,
    extraction: merged,
    verified: body.verified ?? true,
    updatedAt: new Date().toISOString(),
  };

  await persistDocumentToBlobs(updated);

  const log = recordAuditLog({
    action: "document.verified_update",
    actor: auth.actor,
    resourceType: "document",
    resourceId: id,
    encryptionStatus: `AES-256-GCM (KEK:${existing.encryption.keyFingerprint})`,
    metadata: { verified: body.verified ?? true },
  });
  await persistAuditLogToBlobs(log);

  return NextResponse.json({ document: updated });
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  const existedInBlobs = isNetlifyBlobsAvailable()
    ? Boolean(await getDocumentFromBlobs(id))
    : false;
  await deleteEncryptedFileFromBlobs(id);
  const deletedLocal = deleteDocumentRecord(id);
  if (!deletedLocal && !existedInBlobs) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const log = recordAuditLog({
    action: "document.cryptographic_shred",
    actor: auth.actor,
    resourceType: "document",
    resourceId: id,
    encryptionStatus: "OVERWRITTEN_AND_UNLINKED",
    metadata: {},
  });
  await persistAuditLogToBlobs(log);

  return NextResponse.json({ deleted: true, id });
}

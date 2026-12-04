import { NextRequest, NextResponse } from "next/server";
import {
  deleteDocumentRecord,
  getDocumentById,
  recordAuditLog,
  saveDocumentExtraction,
} from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import { deleteEncryptedFileFromBlobs } from "@/lib/security/netlify-blobs";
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
  const document = getDocumentById(id);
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
  const existing = getDocumentById(id);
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

  const updated = saveDocumentExtraction(id, merged, {
    verified: body.verified ?? true,
  });

  recordAuditLog({
    action: "document.verified_update",
    actor: auth.actor,
    resourceType: "document",
    resourceId: id,
    encryptionStatus: `AES-256-GCM (KEK:${existing.encryption.keyFingerprint})`,
    metadata: { verified: body.verified ?? true },
  });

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
  await deleteEncryptedFileFromBlobs(id);
  const deleted = deleteDocumentRecord(id);
  if (!deleted) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  recordAuditLog({
    action: "document.cryptographic_shred",
    actor: auth.actor,
    resourceType: "document",
    resourceId: id,
    encryptionStatus: "OVERWRITTEN_AND_UNLINKED",
    metadata: {},
  });

  return NextResponse.json({ deleted: true, id });
}

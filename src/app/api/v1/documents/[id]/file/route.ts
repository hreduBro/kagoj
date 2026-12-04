import { NextRequest, NextResponse } from "next/server";
import { getDocumentBlobEnvelope, recordAuditLog } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import { readEncryptedBlob } from "@/lib/security/vault";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  const info = getDocumentBlobEnvelope(id);
  if (!info) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  if (info.encryption.zeroRetention || info.encryption.fileShredded || !info.envelope) {
    return NextResponse.json(
      {
        error:
          "Original file was shredded under Zero-Retention policy. Only the encrypted extraction payload is retained.",
      },
      { status: 410 }
    );
  }

  const plaintext = readEncryptedBlob(id, info.envelope);
  if (!plaintext) {
    return NextResponse.json(
      { error: "Encrypted document blob is no longer available." },
      { status: 404 }
    );
  }

  recordAuditLog({
    action: "document.decrypted_preview",
    actor: auth.actor,
    resourceType: "document",
    resourceId: id,
    encryptionStatus: `DECRYPTED_IN_TRANSIT (KEK:${info.encryption.keyFingerprint})`,
    metadata: { fileName: info.fileName },
  });

  return new NextResponse(new Uint8Array(plaintext), {
    status: 200,
    headers: {
      "Content-Type": info.mimeType || "application/octet-stream",
      "Content-Disposition": `inline; filename="${encodeURIComponent(info.fileName)}"`,
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "X-Kagoj-Encryption": "AES-256-GCM",
    },
  });
}

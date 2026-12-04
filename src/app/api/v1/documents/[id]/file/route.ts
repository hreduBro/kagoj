import { NextRequest, NextResponse } from "next/server";
import { getDocumentBlobEnvelope, recordAuditLog } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import { getEncryptedFileFromBlobs } from "@/lib/security/netlify-blobs";
import { decryptBuffer, readEncryptedBlob } from "@/lib/security/vault";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  let plaintext: Buffer | null = null;
  let mimeType = "application/octet-stream";
  let fileName = `${id}.bin`;
  let keyFingerprint = "ACTIVE";

  const localInfo = getDocumentBlobEnvelope(id);
  if (localInfo) {
    if (
      localInfo.encryption.zeroRetention ||
      localInfo.encryption.fileShredded ||
      !localInfo.envelope
    ) {
      return NextResponse.json(
        {
          error:
            "Original file was shredded under Zero-Retention policy. Only the encrypted extraction payload is retained.",
        },
        { status: 410 }
      );
    }
    plaintext = readEncryptedBlob(id, localInfo.envelope);
    mimeType = localInfo.mimeType || mimeType;
    fileName = localInfo.fileName || fileName;
    keyFingerprint = localInfo.encryption.keyFingerprint;
  }

  // Fallback to Netlify Blobs for cross-container serverless reads
  if (!plaintext) {
    const remote = await getEncryptedFileFromBlobs(id);
    if (remote) {
      plaintext = decryptBuffer(remote.ciphertext, remote.meta.envelope);
      mimeType = remote.meta.mimeType || mimeType;
      fileName = remote.meta.fileName || fileName;
      keyFingerprint = remote.meta.encryption.keyFingerprint;
    }
  }

  if (!plaintext) {
    return NextResponse.json(
      { error: "Document not found." },
      { status: 404 }
    );
  }

  recordAuditLog({
    action: "document.decrypted_preview",
    actor: auth.actor,
    resourceType: "document",
    resourceId: id,
    encryptionStatus: `DECRYPTED_IN_TRANSIT (KEK:${keyFingerprint})`,
    metadata: { fileName },
  });

  return new NextResponse(new Uint8Array(plaintext), {
    status: 200,
    headers: {
      "Content-Type": mimeType,
      "Content-Disposition": `inline; filename="${encodeURIComponent(fileName)}"`,
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "X-Kagoj-Encryption": "AES-256-GCM",
    },
  });
}

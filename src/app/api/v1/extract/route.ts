import { NextRequest, NextResponse } from "next/server";
import {
  ingestAndExtractSingle,
  validateUploadFile,
} from "@/lib/batch/processor";
import { authenticateRequest } from "@/lib/security/auth";
import { reassembleUploadChunks } from "@/lib/security/netlify-blobs";

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    let fileName = "document.png";
    let mimeType = "image/png";
    let buffer: Buffer;
    let documentTypeHint: string | null = null;
    let languageHint: string | null = null;
    let zeroRetention = false;
    let piiRedacted = false;
    let clientSideEncrypted = false;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!file || !(file instanceof File)) {
        return NextResponse.json(
          { error: 'Missing "file" field in multipart/form-data upload.' },
          { status: 400 }
        );
      }
      fileName = file.name || "uploaded-document";
      mimeType = file.type || "application/octet-stream";
      buffer = Buffer.from(await file.arrayBuffer());
      documentTypeHint = formData.get("documentTypeHint")?.toString() || null;
      languageHint = formData.get("languageHint")?.toString() || null;
      zeroRetention = formData.get("zeroRetention") === "true";
      piiRedacted = formData.get("piiRedacted") === "true";
      clientSideEncrypted = formData.get("clientSideEncrypted") === "true";
    } else if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        fileName?: string;
        mimeType?: string;
        base64Data?: string;
        uploadId?: string;
        totalChunks?: number;
        documentTypeHint?: string;
        languageHint?: string;
        zeroRetention?: boolean;
        piiRedacted?: boolean;
        clientSideEncrypted?: boolean;
      };
      if (body.uploadId && body.totalChunks) {
        buffer = await reassembleUploadChunks(
          body.uploadId,
          Number(body.totalChunks)
        );
        fileName = body.fileName || "uploaded-document.pdf";
        mimeType = body.mimeType || "application/octet-stream";
      } else if (body.base64Data) {
        const cleanedBase64 = body.base64Data.replace(/^data:[^;]+;base64,/, "");
        fileName = body.fileName || "api-document.png";
        mimeType = body.mimeType || "image/png";
        buffer = Buffer.from(cleanedBase64, "base64");
      } else {
        return NextResponse.json(
          { error: 'Missing "base64Data" or "uploadId" in JSON payload.' },
          { status: 400 }
        );
      }
      documentTypeHint = body.documentTypeHint || null;
      languageHint = body.languageHint || null;
      zeroRetention = Boolean(body.zeroRetention);
      piiRedacted = Boolean(body.piiRedacted);
      clientSideEncrypted = Boolean(body.clientSideEncrypted);
    } else {
      return NextResponse.json(
        {
          error:
            "Unsupported Content-Type. Use multipart/form-data (with 'file') or application/json (with 'base64Data').",
        },
        { status: 415 }
      );
    }

    const validationError = validateUploadFile(mimeType, buffer.length);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const doc = await ingestAndExtractSingle({
      fileName,
      mimeType,
      buffer,
      documentTypeHint,
      languageHint,
      zeroRetention,
      piiRedacted,
      clientSideEncrypted,
      actor: auth.actor,
    });

    return NextResponse.json({ document: doc }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to extract document.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

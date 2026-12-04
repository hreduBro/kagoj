import { NextRequest, NextResponse } from "next/server";
import {
  enqueueBatchJob,
  validateUploadFile,
  type BatchFileItem,
} from "@/lib/batch/processor";
import { listBatches } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import {
  isNetlifyBlobsAvailable,
  listBatchesFromBlobs,
  reassembleUploadChunks,
} from "@/lib/security/netlify-blobs";

export async function GET(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const batches = isNetlifyBlobsAvailable()
    ? await listBatchesFromBlobs(50)
    : listBatches(50);
  return NextResponse.json({ batches, count: batches.length });
}

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    const files: BatchFileItem[] = [];
    let name = "";
    let zeroRetention = false;
    let piiRedacted = false;
    let documentTypeHint: string | null = null;
    let languageHint: string | null = null;
    let webhookUrl: string | null = null;

    if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        name?: string;
        zeroRetention?: boolean;
        piiRedacted?: boolean;
        documentTypeHint?: string;
        languageHint?: string;
        webhookUrl?: string;
        uploads?: Array<{
          uploadId: string;
          totalChunks: number;
          fileName: string;
          mimeType: string;
        }>;
      };

      const uploads = Array.isArray(body.uploads) ? body.uploads : [];
      if (uploads.length > 50) {
        return NextResponse.json(
          { error: "Maximum 50 files allowed per batch." },
          { status: 400 }
        );
      }

      for (const item of uploads) {
        const buffer = await reassembleUploadChunks(
          item.uploadId,
          Number(item.totalChunks)
        );
        const err = validateUploadFile(item.mimeType, buffer.length);
        if (err) {
          return NextResponse.json(
            { error: `File "${item.fileName}": ${err}` },
            { status: 400 }
          );
        }
        files.push({
          fileName: item.fileName || "batch-file",
          mimeType: item.mimeType || "application/octet-stream",
          buffer,
        });
      }

      name =
        body.name?.trim() ||
        `Batch ${new Date().toLocaleTimeString("en-US", { hour12: false })} (${files.length} files)`;
      zeroRetention = Boolean(body.zeroRetention);
      piiRedacted = Boolean(body.piiRedacted);
      documentTypeHint = body.documentTypeHint || null;
      languageHint = body.languageHint || null;
      webhookUrl = body.webhookUrl?.trim() || null;
    } else {
      const formData = await request.formData();
      const rawFiles = formData.getAll("files");

      for (const entry of rawFiles) {
        if (entry instanceof File) {
          const buffer = Buffer.from(await entry.arrayBuffer());
          const err = validateUploadFile(entry.type, buffer.length);
          if (err) {
            return NextResponse.json(
              { error: `File "${entry.name}": ${err}` },
              { status: 400 }
            );
          }
          files.push({
            fileName: entry.name || "batch-file",
            mimeType: entry.type || "application/octet-stream",
            buffer,
          });
        }
      }

      name =
        formData.get("name")?.toString().trim() ||
        `Batch ${new Date().toLocaleTimeString("en-US", { hour12: false })} (${files.length} files)`;
      zeroRetention = formData.get("zeroRetention") === "true";
      piiRedacted = formData.get("piiRedacted") === "true";
      documentTypeHint = formData.get("documentTypeHint")?.toString() || null;
      languageHint = formData.get("languageHint")?.toString() || null;
      webhookUrl = formData.get("webhookUrl")?.toString().trim() || null;
    }

    if (files.length === 0) {
      return NextResponse.json(
        { error: 'Please attach at least one file under form field "files".' },
        { status: 400 }
      );
    }

    if (files.length > 50) {
      return NextResponse.json(
        { error: "Maximum 50 files allowed per batch." },
        { status: 400 }
      );
    }

    const batch = await enqueueBatchJob({
      name,
      files,
      zeroRetention,
      piiRedacted,
      documentTypeHint,
      languageHint,
      webhookUrl,
      actor: auth.actor,
    });

    return NextResponse.json({ batch }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to start batch job.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

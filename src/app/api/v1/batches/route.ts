import { NextRequest, NextResponse } from "next/server";
import {
  enqueueBatchJob,
  validateUploadFile,
  type BatchFileItem,
} from "@/lib/batch/processor";
import { listBatches } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";

export async function GET(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const batches = listBatches(50);
  return NextResponse.json({ batches, count: batches.length });
}

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const rawFiles = formData.getAll("files");
    const files: BatchFileItem[] = [];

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

    const name =
      formData.get("name")?.toString().trim() ||
      `Batch ${new Date().toLocaleTimeString("en-US", { hour12: false })} (${files.length} files)`;
    const zeroRetention = formData.get("zeroRetention") === "true";
    const piiRedacted = formData.get("piiRedacted") === "true";
    const documentTypeHint = formData.get("documentTypeHint")?.toString() || null;
    const languageHint = formData.get("languageHint")?.toString() || null;
    const webhookUrl = formData.get("webhookUrl")?.toString().trim() || null;

    const batch = enqueueBatchJob({
      name,
      files,
      zeroRetention,
      piiRedacted,
      documentTypeHint,
      languageHint,
      webhookUrl,
      actor: auth.actor,
    });

    return NextResponse.json({ batch }, { status: 202 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to start batch job.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

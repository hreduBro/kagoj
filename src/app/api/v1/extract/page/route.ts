import { NextRequest, NextResponse } from "next/server";
import { validateUploadFile } from "@/lib/batch/processor";
import { extractDocumentData } from "@/lib/extraction/engine";
import { authenticateRequest } from "@/lib/security/auth";

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  let file: File;
  let mimeType: string;
  let fileName: string;
  let buffer: Buffer;
  let pageNumber: number;
  let totalPages: number;
  let documentTypeHint: string | null;
  let languageHint: string | null;

  try {
    const formData = await request.formData();
    const raw = formData.get("file");
    if (!raw || !(raw instanceof File)) {
      return NextResponse.json(
        { error: 'Missing "file" field for page extraction.' },
        { status: 400 }
      );
    }
    file = raw;
    mimeType = file.type || "image/jpeg";
    fileName = file.name || "page.jpg";
    buffer = Buffer.from(await file.arrayBuffer());

    const validationError = validateUploadFile(mimeType, buffer.length);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    pageNumber = Number(formData.get("pageNumber") || 1);
    totalPages = Number(formData.get("totalPages") || 1);
    documentTypeHint = formData.get("documentTypeHint")?.toString() || null;
    languageHint = formData.get("languageHint")?.toString() || null;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Invalid page upload request.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  // Stream NDJSON progress + final result so Netlify never hits the 30s non-streaming timeout
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          // stream already closed
        }
      };

      send({ type: "start", pageNumber, totalPages });

      let lastSentAt = 0;
      const heartbeat = setInterval(() => {
        send({ type: "heartbeat", pageNumber });
      }, 4500);

      try {
        const extraction = await extractDocumentData({
          buffer,
          mimeType,
          fileName:
            totalPages > 1
              ? `${fileName} (Page ${pageNumber} of ${totalPages})`
              : fileName,
          documentTypeHint,
          languageHint,
          onChunk: (chars) => {
            const now = Date.now();
            if (now - lastSentAt >= 350) {
              lastSentAt = now;
              send({ type: "progress", pageNumber, chars });
            }
          },
        });

        send({ type: "result", extraction, pageNumber, totalPages });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to extract page.";
        send({ type: "error", error: message });
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // ignore
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "X-Accel-Buffering": "no",
    },
  });
}

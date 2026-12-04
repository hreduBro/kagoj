import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/security/auth";
import { putUploadChunk } from "@/lib/security/netlify-blobs";

const MAX_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB (safely under Netlify's 6 MB Function limit)
const MAX_CHUNKS = 12; // Up to ~40 MB total

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const uploadId = request.headers.get("x-upload-id")?.trim() || "";
    const chunkIndex = Number(request.headers.get("x-chunk-index"));
    const totalChunks = Number(request.headers.get("x-total-chunks"));

    if (!uploadId || !/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      return NextResponse.json(
        { error: "Invalid or missing X-Upload-Id header." },
        { status: 400 }
      );
    }

    if (
      !Number.isInteger(chunkIndex) ||
      !Number.isInteger(totalChunks) ||
      chunkIndex < 0 ||
      totalChunks < 1 ||
      totalChunks > MAX_CHUNKS ||
      chunkIndex >= totalChunks
    ) {
      return NextResponse.json(
        { error: "Invalid chunk index or total chunk count." },
        { status: 400 }
      );
    }

    const arrayBuffer = await request.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      return NextResponse.json(
        { error: "Chunk payload is empty." },
        { status: 400 }
      );
    }
    if (arrayBuffer.byteLength > MAX_CHUNK_BYTES) {
      return NextResponse.json(
        { error: "Chunk exceeds 4 MB limit." },
        { status: 413 }
      );
    }

    await putUploadChunk(uploadId, chunkIndex, Buffer.from(arrayBuffer));

    return NextResponse.json(
      {
        ok: true,
        uploadId,
        chunkIndex,
        totalChunks,
        bytesReceived: arrayBuffer.byteLength,
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to store upload chunk.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

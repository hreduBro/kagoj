export const CHUNK_THRESHOLD_BYTES = 3.5 * 1024 * 1024; // 3.5 MB (safely below Netlify's 6 MB Function limit)
export const CHUNK_SIZE_BYTES = 3 * 1024 * 1024; // 3 MB per chunk

export interface UploadedChunkRef {
  uploadId: string;
  totalChunks: number;
  fileName: string;
  mimeType: string;
}

export async function parseApiResponse<T>(
  res: Response
): Promise<{ data: T | null; error: string | null }> {
  const contentType = res.headers.get("content-type") || "";
  const rawText = await res.text();

  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawText) as T & { error?: string };
      if (!res.ok) {
        return {
          data: parsed,
          error: parsed.error || `Request failed (HTTP ${res.status}).`,
        };
      }
      return { data: parsed, error: null };
    } catch {
      // fall through to generic text handling
    }
  }

  if (!res.ok) {
    if (res.status === 413) {
      return {
        data: null,
        error:
          "File payload exceeded server request limit (HTTP 413). Please retry so chunked upload can transfer it safely.",
      };
    }
    if (res.status === 504 || res.status === 502) {
      return {
        data: null,
        error:
          "Extraction timed out on this large multi-page document (HTTP 504). Please try again.",
      };
    }
    const snippet = rawText.trim().slice(0, 180);
    return {
      data: null,
      error: snippet
        ? `Server error (HTTP ${res.status}): ${snippet}`
        : `Server error (HTTP ${res.status}).`,
    };
  }

  return { data: null, error: "Unexpected non-JSON response from server." };
}

function generateUploadId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `upl_${hex}`;
}

export async function uploadFileInChunks(
  file: File,
  onProgress?: (chunkIndex: number, totalChunks: number) => void
): Promise<UploadedChunkRef> {
  const uploadId = generateUploadId();
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));

  for (let i = 0; i < totalChunks; i++) {
    onProgress?.(i + 1, totalChunks);
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const slice = file.slice(start, end);

    const res = await fetch("/api/v1/uploads/chunk", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Upload-Id": uploadId,
        "X-Chunk-Index": String(i),
        "X-Total-Chunks": String(totalChunks),
      },
      body: slice,
    });

    const { error } = await parseApiResponse<{ ok?: boolean }>(res);
    if (error) {
      throw new Error(
        `Chunk ${i + 1}/${totalChunks} failed for "${file.name}": ${error}`
      );
    }
  }

  return {
    uploadId,
    totalChunks,
    fileName: file.name || "uploaded-document",
    mimeType: file.type || "application/octet-stream",
  };
}

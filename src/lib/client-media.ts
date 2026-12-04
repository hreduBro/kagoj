import type {
  ExtractedField,
  ExtractedLineItem,
  ExtractionResult,
} from "./types";

export interface RenderedPageImage {
  pageNumber: number;
  totalPages: number;
  blob: Blob;
  fileName: string;
  mimeType: "image/jpeg";
}

const TARGET_MAX_DIM = 1400; // Crisp for Bengali handwriting, ~200-350 KB JPEG
const MAX_AI_IMAGE_BYTES = 550 * 1024; // 550 KB ceiling per page to stay well inside free-tier AI token/size limits

async function canvasToCompactJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  const qualities = [0.8, 0.68, 0.55];
  let lastBlob: Blob | null = null;
  for (const q of qualities) {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Canvas JPEG encoding failed"))),
        "image/jpeg",
        q
      );
    });
    lastBlob = blob;
    if (blob.size <= MAX_AI_IMAGE_BYTES) {
      return blob;
    }
  }
  return lastBlob!;
}

/**
 * Renders every page of a PDF in the browser using pdfjs-dist into compact,
 * high-legibility JPEG images (~200-400 KB each) so multi-page PDFs never hit
 * AI Gateway input_tokens_exceeded or 6 MB Function limits.
 */
export async function renderPdfToPageImages(
  file: File,
  onProgress?: (pageNumber: number, totalPages: number) => void
): Promise<RenderedPageImage[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;
  const pages: RenderedPageImage[] = [];
  const baseName = file.name.replace(/\.pdf$/i, "");

  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
    onProgress?.(pageNumber, totalPages);
    const page = await pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const longestSide = Math.max(baseViewport.width, baseViewport.height);
    const scale = Math.min(2.0, Math.max(1.0, TARGET_MAX_DIM / longestSide));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not initialize 2D canvas for PDF rendering.");
    }

    // White background so transparent PDFs render cleanly as JPEG
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, canvas, viewport }).promise;
    const blob = await canvasToCompactJpeg(canvas);

    // Free canvas memory promptly
    canvas.width = 0;
    canvas.height = 0;

    pages.push({
      pageNumber,
      totalPages,
      blob,
      fileName: `${baseName}-page-${pageNumber}.jpg`,
      mimeType: "image/jpeg",
    });
  }

  await loadingTask.destroy();
  return pages;
}

/**
 * Compresses large raster images (> 600 KB, non-SVG) on a browser canvas so
 * high-megapixel phone photos never exceed free-tier AI request limits.
 */
export async function compressImageForExtraction(file: File): Promise<File> {
  if (
    !file.type.startsWith("image/") ||
    file.type === "image/svg+xml" ||
    file.size <= 600 * 1024
  ) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  try {
    const longestSide = Math.max(bitmap.width, bitmap.height);
    const scale = longestSide > TARGET_MAX_DIM ? TARGET_MAX_DIM / longestSide : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const blob = await canvasToCompactJpeg(canvas);
    canvas.width = 0;
    canvas.height = 0;

    const outName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], outName, { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

/**
 * Merges per-page ExtractionResult objects into a single unified ExtractionResult.
 */
export function mergePageExtractions(
  pageResults: Array<{ pageNumber: number; result: ExtractionResult }>,
  originalFileName: string
): ExtractionResult {
  if (pageResults.length === 1) {
    return pageResults[0].result;
  }

  const first = pageResults[0].result;
  const languages = Array.from(
    new Set(pageResults.flatMap((p) => p.result.detectedLanguages || []))
  );

  const avgConfidence =
    pageResults.reduce((sum, p) => sum + (p.result.overallConfidence || 0.9), 0) /
    pageResults.length;

  const totalMs = pageResults.reduce(
    (sum, p) => sum + (p.result.processingMs || 0),
    0
  );

  const mergedFields: ExtractedField[] = [];
  const seenKeyCounts = new Map<string, number>();
  for (const { pageNumber, result } of pageResults) {
    for (const f of result.fields || []) {
      const count = (seenKeyCounts.get(f.key) || 0) + 1;
      seenKeyCounts.set(f.key, count);
      mergedFields.push({
        ...f,
        key: count > 1 ? `${f.key}_p${pageNumber}` : f.key,
        label: count > 1 ? `${f.label} (Page ${pageNumber})` : f.label,
        category: f.category || `Page ${pageNumber}`,
      });
    }
  }

  // Union of all columns across pages, with "Page" first
  const headerSet = new Set<string>(["Page"]);
  for (const { result } of pageResults) {
    for (const h of result.lineItemsHeader || []) {
      if (h && h.toLowerCase() !== "page") {
        headerSet.add(h);
      }
    }
  }
  const mergedHeader = Array.from(headerSet);

  const mergedLineItems: ExtractedLineItem[] = [];
  for (const { pageNumber, result } of pageResults) {
    (result.lineItems || []).forEach((item, idx) => {
      mergedLineItems.push({
        id: `p${pageNumber}-${item.id || `row-${idx + 1}`}`,
        columns: {
          Page: `Page ${pageNumber}`,
          ...(item.columns || {}),
        },
        confidence: item.confidence ?? 0.9,
      });
    });
  }

  const mergedTranscript = pageResults
    .map(
      ({ pageNumber, result }) =>
        `=== Page ${pageNumber} ===\n${result.rawTranscript || "(No text detected)"}`
    )
    .join("\n\n");

  const mergedSummary = pageResults
    .map(({ pageNumber, result }) => `Page ${pageNumber}: ${result.summary}`)
    .join(" ");

  const translatedParts = pageResults
    .filter((p) => p.result.translatedSummary)
    .map(
      ({ pageNumber, result }) =>
        `Page ${pageNumber}: ${result.translatedSummary}`
    );

  const warnings = Array.from(
    new Set(pageResults.flatMap((p) => p.result.warnings || []))
  );

  return {
    documentType: first.documentType,
    documentTypeLabel: `${first.documentTypeLabel} (${pageResults.length} Pages)`,
    title: `${originalFileName.replace(/\.pdf$/i, "")} (${pageResults.length} Pages)`,
    detectedLanguages: languages.length > 0 ? languages : ["English"],
    isHandwritten: pageResults.some((p) => p.result.isHandwritten),
    overallConfidence: Math.max(0, Math.min(1, avgConfidence)),
    summary: mergedSummary,
    translatedSummary:
      translatedParts.length > 0 ? translatedParts.join(" ") : undefined,
    fields: mergedFields,
    lineItemsHeader: mergedLineItems.length > 0 ? mergedHeader : [],
    lineItems: mergedLineItems,
    rawTranscript: mergedTranscript,
    warnings,
    provider: first.provider,
    model: first.model,
    processingMs: totalMs,
  };
}

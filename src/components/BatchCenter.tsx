"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileStack,
  Flame,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Shield,
  Sparkles,
  Upload,
  XCircle,
} from "lucide-react";
import type { BatchRecord, DocumentRecord } from "@/lib/types";
import {
  CHUNK_THRESHOLD_BYTES,
  parseApiResponse,
  uploadFileInChunks,
  type UploadedChunkRef,
} from "@/lib/client-upload";
import {
  compressImageForExtraction,
  renderPdfToPageImages,
} from "@/lib/client-media";

interface BatchCenterProps {
  selectedBatchId?: string | null;
  onSelectBatch?: (batchId: string | null) => void;
  onOpenDocument: (doc: DocumentRecord, batchId?: string | null) => void;
  onRefreshGlobal: () => void;
}

export function BatchCenter({
  selectedBatchId,
  onSelectBatch,
  onOpenDocument,
  onRefreshGlobal,
}: BatchCenterProps) {
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [selectedBatch, setSelectedBatch] = useState<BatchRecord | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [batchName, setBatchName] = useState("");
  const [zeroRetention, setZeroRetention] = useState(false);
  const [piiRedacted, setPiiRedacted] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchBatches = useCallback(async () => {
    const res = await fetch("/api/v1/batches");
    if (res.ok) {
      const data = (await res.json()) as { batches: BatchRecord[] };
      setBatches(data.batches);
    }
  }, []);

  const fetchBatchDetail = useCallback(async (id: string) => {
    const res = await fetch(`/api/v1/batches/${id}`);
    if (res.ok) {
      const data = (await res.json()) as { batch: BatchRecord };
      setSelectedBatch(data.batch);
      return data.batch;
    }
    return null;
  }, []);

  useEffect(() => {
    void fetchBatches();
  }, [fetchBatches]);

  // Sync selected batch from URL / parent route (supports refresh and browser Back/Forward)
  useEffect(() => {
    if (selectedBatchId) {
      void fetchBatchDetail(selectedBatchId);
    } else if (selectedBatchId === null) {
      setSelectedBatch(null);
    }
  }, [selectedBatchId, fetchBatchDetail]);

  // Poll active processing batches every 1.2s
  useEffect(() => {
    const hasActive =
      batches.some((b) => b.status === "queued" || b.status === "processing") ||
      selectedBatch?.status === "queued" ||
      selectedBatch?.status === "processing";

    if (!hasActive) return;

    const timer = setInterval(() => {
      void fetchBatches();
      if (selectedBatch) {
        void fetchBatchDetail(selectedBatch.id);
      }
      onRefreshGlobal();
    }, 1200);

    return () => clearInterval(timer);
  }, [batches, selectedBatch, fetchBatches, fetchBatchDetail, onRefreshGlobal]);

  const handleLoadSampleBatch = async () => {
    setError(null);
    const samples = [
      { url: "/samples/sample-prescription.svg", name: "doctor-prescription-rx.svg" },
      { url: "/samples/sample-halkhata.svg", name: "padma-traders-halkhata-p18.svg" },
      { url: "/samples/sample-handwritten-note.svg", name: "sylhet-depot-handwritten-note.svg" },
    ];
    const files: File[] = [];
    for (const s of samples) {
      const res = await fetch(s.url);
      const blob = await res.blob();
      files.push(new File([blob], s.name, { type: "image/svg+xml" }));
    }
    setQueuedFiles(files);
    setBatchName("Mixed Multilingual Batch (Rx + Halkhata + Note)");
  };

  const handleStartBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (queuedFiles.length === 0) {
      setError("Add at least one image or PDF to start a batch.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // Split PDFs into compact per-page JPEGs and compress huge images so
      // every batch item fits well inside free-tier AI token & size limits.
      const preparedFiles: File[] = [];
      for (const f of queuedFiles) {
        const isPdf =
          f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");
        if (isPdf) {
          const pages = await renderPdfToPageImages(f);
          for (const p of pages) {
            preparedFiles.push(
              new File([p.blob], p.fileName, { type: p.mimeType })
            );
          }
        } else {
          preparedFiles.push(await compressImageForExtraction(f));
        }
      }

      const totalBytes = preparedFiles.reduce((sum, f) => sum + f.size, 0);
      let res: Response;

      if (totalBytes > CHUNK_THRESHOLD_BYTES) {
        const uploads: UploadedChunkRef[] = [];
        for (const f of preparedFiles) {
          const ref = await uploadFileInChunks(f);
          uploads.push(ref);
        }
        res = await fetch("/api/v1/batches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: batchName.trim() || undefined,
            zeroRetention,
            piiRedacted,
            webhookUrl: webhookUrl.trim() || undefined,
            uploads,
          }),
        });
      } else {
        const fd = new FormData();
        preparedFiles.forEach((f) => fd.append("files", f));
        if (batchName.trim()) fd.append("name", batchName.trim());
        fd.append("zeroRetention", String(zeroRetention));
        fd.append("piiRedacted", String(piiRedacted));
        if (webhookUrl.trim()) fd.append("webhookUrl", webhookUrl.trim());

        res = await fetch("/api/v1/batches", { method: "POST", body: fd });
      }

      const { data, error: apiError } = await parseApiResponse<{
        batch?: BatchRecord;
        error?: string;
      }>(res);
      if (apiError || !data?.batch) {
        throw new Error(apiError || "Batch submission failed");
      }
      setQueuedFiles([]);
      setBatchName("");
      setSelectedBatch(data.batch);
      onSelectBatch?.(data.batch.id);
      await fetchBatches();
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start batch.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryBatch = async (id: string) => {
    await fetch(`/api/v1/batches/${id}`, { method: "POST" });
    await fetchBatchDetail(id);
    await fetchBatches();
  };

  const handleExportBatchJson = () => {
    if (!selectedBatch) return;
    const blob = new Blob([JSON.stringify(selectedBatch, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = `${selectedBatch.id}-export.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Batch Uploader Card */}
      <form
        onSubmit={handleStartBatch}
        className="bg-white rounded-2xl border border-[#E5DFD3] p-6 shadow-xs space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl font-bold text-[#141A23] flex items-center gap-2">
              <FileStack className="w-5 h-5 text-[#0F766E]" />
              Batch Extraction Pipeline
            </h2>
            <p className="text-xs text-[#57534E] mt-0.5">
              Upload up to 50 prescriptions, halkhata pages, handwritten notes,
              or PDFs simultaneously. Processed concurrently with AES-256-GCM
              encryption.
            </p>
          </div>
          <button
            type="button"
            onClick={handleLoadSampleBatch}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#FAF8F4] border border-[#E5DFD3] text-[#141A23] hover:border-[#0F766E] transition cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#C2410C]" />
            Load 3 Sample Docs
          </button>
        </div>

        {/* Multi-file Dropzone */}
        <label className="block border-2 border-dashed border-[#D6CFC2] hover:border-[#0F766E] rounded-2xl p-6 text-center bg-[#FAF8F4]/70 transition cursor-pointer">
          <input
            type="file"
            multiple
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => {
              const list = Array.from(e.target.files || []);
              if (list.length > 0) {
                setQueuedFiles((prev) => [...prev, ...list]);
              }
            }}
          />
          <Upload className="w-7 h-7 mx-auto text-[#0F766E] mb-2" />
          <p className="text-sm font-semibold text-[#141A23]">
            Drop multiple images or PDFs here, or click to browse
          </p>
          <p className="text-xs text-[#78716C] mt-1">
            PNG, JPG, WEBP, SVG, PDF · Up to 25 MB per file
          </p>
        </label>

        {queuedFiles.length > 0 && (
          <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3]">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-[#141A23]">
                Staged Files ({queuedFiles.length})
              </span>
              <button
                type="button"
                onClick={() => setQueuedFiles([])}
                className="text-xs text-[#C2410C] font-semibold hover:underline cursor-pointer"
              >
                Clear All
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {queuedFiles.map((f, idx) => (
                <span
                  key={`${f.name}-${idx}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E5DFD3] text-xs text-[#141A23]"
                >
                  <span className="truncate max-w-[180px]">{f.name}</span>
                  <span className="text-[10px] text-[#78716C]">
                    {(f.size / 1024).toFixed(0)}KB
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Batch Options */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#57534E] mb-1">
              Batch Name
            </label>
            <input
              type="text"
              value={batchName}
              onChange={(e) => setBatchName(e.target.value)}
              placeholder="e.g. Dhaka Clinic Daily Rx Batch"
              className="w-full px-3 py-2 rounded-xl border border-[#E5DFD3] text-xs bg-white focus:outline-none focus:border-[#0F766E]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#57534E] mb-1">
              Completion Webhook URL (Optional)
            </label>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://erp.company.com/webhooks/kagoj"
              className="w-full px-3 py-2 rounded-xl border border-[#E5DFD3] text-xs bg-white focus:outline-none focus:border-[#0F766E]"
            />
          </div>
          <div className="flex items-end gap-3 pb-1">
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#141A23] cursor-pointer">
              <input
                type="checkbox"
                checked={zeroRetention}
                onChange={(e) => setZeroRetention(e.target.checked)}
                className="accent-[#C2410C]"
              />
              <Flame className="w-3.5 h-3.5 text-[#C2410C]" />
              Zero-Retention
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#141A23] cursor-pointer">
              <input
                type="checkbox"
                checked={piiRedacted}
                onChange={(e) => setPiiRedacted(e.target.checked)}
                className="accent-[#0F766E]"
              />
              <Shield className="w-3.5 h-3.5 text-[#0F766E]" />
              Redact PII
            </label>
          </div>
        </div>

        {error && (
          <p className="text-xs font-medium text-[#C2410C] bg-[#C2410C]/10 px-3 py-2 rounded-lg">
            {error}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting || queuedFiles.length === 0}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-[#141A23] text-[#FAF8F4] hover:bg-[#0F766E] disabled:opacity-50 transition cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-4 h-4" />
            )}
            {submitting
              ? "Encrypting & Launching Batch..."
              : `Start Batch (${queuedFiles.length} ${queuedFiles.length === 1 ? "file" : "files"})`}
          </button>
        </div>
      </form>

      {/* Batch History & Live Detail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white rounded-2xl border border-[#E5DFD3] p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-[#141A23] flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-[#0F766E]" />
              Batch Jobs ({batches.length})
            </h3>
            <button
              type="button"
              onClick={() => void fetchBatches()}
              className="p-1.5 rounded-lg hover:bg-[#FAF8F4] text-[#78716C] cursor-pointer"
              aria-label="Refresh batches"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {batches.length === 0 ? (
            <p className="text-xs text-[#78716C] py-8 text-center">
              No batch jobs yet. Load the 3 sample documents above to test batch
              extraction.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
              {batches.map((b) => {
                const pct =
                  b.totalFiles > 0
                    ? Math.round(
                        ((b.completedFiles + b.failedFiles) / b.totalFiles) * 100
                      )
                    : 0;
                const active = selectedBatch?.id === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      onSelectBatch?.(b.id);
                      void fetchBatchDetail(b.id);
                    }}
                    className={`w-full text-left p-3.5 rounded-xl border transition cursor-pointer ${
                      active
                        ? "border-[#0F766E] bg-[#0F766E]/5"
                        : "border-[#E5DFD3] hover:border-[#0F766E]/40 bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#141A23] truncate">
                        {b.name}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          b.status === "completed"
                            ? "bg-emerald-50 text-emerald-700"
                            : b.status === "failed"
                              ? "bg-red-50 text-red-700"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {b.status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full rounded-full bg-[#F3EFE6] overflow-hidden">
                      <div
                        className="h-full bg-[#0F766E] transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#78716C]">
                      <span>
                        {b.completedFiles}/{b.totalFiles} extracted
                        {b.failedFiles > 0 ? ` · ${b.failedFiles} failed` : ""}
                      </span>
                      <span className="font-mono">{b.id}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Selected Batch Inspector */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-[#E5DFD3] p-5 shadow-xs">
          {!selectedBatch ? (
            <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center text-[#78716C]">
              <FileStack className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-xs">
                Select a batch job on the left to inspect per-document status
                and preview extracted results.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E5DFD3]">
                <div>
                  <h3 className="font-serif text-lg font-bold text-[#141A23]">
                    {selectedBatch.name}
                  </h3>
                  <p className="text-xs text-[#78716C] font-mono">
                    {selectedBatch.id} · {selectedBatch.completedFiles}/
                    {selectedBatch.totalFiles} completed
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {selectedBatch.failedFiles > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleRetryBatch(selectedBatch.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-100 text-amber-900 hover:bg-amber-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Failed
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleExportBatchJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#141A23] text-white hover:bg-[#0F766E] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Batch JSON
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#E5DFD3] border border-[#E5DFD3] rounded-xl overflow-hidden">
                {(selectedBatch.documents || []).map((doc) => (
                  <div
                    key={doc.id}
                    className="px-4 py-3 flex items-center justify-between gap-3 bg-white hover:bg-[#FAF8F4]/60 transition"
                  >
                    <div className="min-w-0 flex items-center gap-2.5">
                      {doc.status === "completed" ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : doc.status === "failed" ? (
                        <XCircle className="w-4 h-4 text-[#C2410C] shrink-0" />
                      ) : (
                        <Clock className="w-4 h-4 text-amber-600 animate-pulse shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[#141A23] truncate">
                          {doc.fileName}
                        </p>
                        <p className="text-[11px] text-[#78716C]">
                          {doc.extraction?.documentTypeLabel || doc.status}
                          {doc.overallConfidence
                            ? ` · ${Math.round(doc.overallConfidence * 100)}% conf.`
                            : ""}
                        </p>
                      </div>
                    </div>

                    {doc.status === "completed" && (
                      <button
                        type="button"
                        onClick={() => onOpenDocument(doc, selectedBatch.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-[#E5DFD3] hover:border-[#0F766E] text-[#141A23] cursor-pointer shrink-0"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#0F766E]" />
                        Preview
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

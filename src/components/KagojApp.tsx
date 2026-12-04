"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Code2,
  FileSearch,
  FileStack,
  FileText,
  Flame,
  FolderLock,
  Loader2,
  Lock,
  Menu,
  NotebookPen,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Upload,
  X,
} from "lucide-react";
import type { DocumentRecord, ExtractionResult } from "@/lib/types";
import { computeFileSha256 } from "@/lib/security/client-crypto";
import {
  CHUNK_THRESHOLD_BYTES,
  parseApiResponse,
  uploadFileInChunks,
} from "@/lib/client-upload";
import {
  compressImageForExtraction,
  mergePageExtractions,
  renderPdfToPageImages,
} from "@/lib/client-media";
import { KagojWordmark } from "./KagojLogo";
import { DocumentPreviewer } from "./DocumentPreviewer";
import { BatchCenter } from "./BatchCenter";
import { ApiServiceHub } from "./ApiServiceHub";
import { SecurityBrandHub } from "./SecurityBrandHub";

type NavView = "extract" | "vault" | "batch" | "api" | "security";

interface HealthResponse {
  vault: {
    algorithm: string;
    keyWrapping: string;
    keyFingerprint: string;
    keySource: string;
  };
  extraction: {
    provider: "gemini" | "demo";
    model: string;
    configured: boolean;
  };
  metrics: {
    totalDocuments: number;
    completedDocuments: number;
    verifiedDocuments: number;
    avgConfidence: number;
    totalBatches: number;
    activeApiKeys: number;
  };
}

const SAMPLE_CARDS = [
  {
    id: "prescription",
    title: "Doctor Prescription (Rx)",
    subtitle: "Bangla + English handwritten medications & vitals",
    url: "/samples/sample-prescription.svg",
    fileName: "doctor-prescription-rx.svg",
    hint: "prescription",
    icon: Stethoscope,
    accent: "text-[#0F766E] bg-[#0F766E]/10",
  },
  {
    id: "halkhata",
    title: "Bengali Halkhata (হালখাতা)",
    subtitle: "Red-ruled wholesale ledger with জমা / বাকি totals",
    url: "/samples/sample-halkhata.svg",
    fileName: "padma-traders-halkhata-p18.svg",
    hint: "halkhata",
    icon: BookOpen,
    accent: "text-[#C2410C] bg-[#C2410C]/10",
  },
  {
    id: "note",
    title: "Handwritten Field Note",
    subtitle: "Bilingual depot audit, inventory & action items",
    url: "/samples/sample-handwritten-note.svg",
    fileName: "sylhet-depot-handwritten-note.svg",
    hint: "handwritten_note",
    icon: NotebookPen,
    accent: "text-indigo-700 bg-indigo-50",
  },
] as const;

export function KagojApp() {
  const [view, setView] = useState<NavView>("extract");
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [returnSource, setReturnSource] = useState<"batch" | "vault" | null>(
    null
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);
  const [localPreviewUrls, setLocalPreviewUrls] = useState<
    Record<string, string>
  >({});

  // Sync navigation state to URL query params so refresh & browser Back/Forward work
  const navigateTo = useCallback(
    (
      next: {
        view: NavView;
        docId?: string | null;
        batchId?: string | null;
        from?: "batch" | "vault" | null;
      },
      replace = false
    ) => {
      setView(next.view);
      setSelectedBatchId(next.batchId ?? null);
      setReturnSource(next.from ?? null);
      if (next.docId === null) {
        setActiveDoc(null);
      }

      if (typeof window !== "undefined") {
        const params = new URLSearchParams();
        if (next.view !== "extract" || next.docId || next.batchId) {
          params.set("view", next.view);
        }
        if (next.docId) params.set("doc", next.docId);
        if (next.batchId) params.set("batch", next.batchId);
        if (next.from) params.set("from", next.from);
        const query = params.toString();
        const url = query ? `/?${query}` : "/";
        const method = replace ? "replaceState" : "pushState";
        window.history[method]({}, "", url);
      }
    },
    []
  );

  // Restore view, selected batch, and active document from URL on mount & browser Back/Forward
  useEffect(() => {
    const syncFromUrl = async () => {
      const params = new URLSearchParams(window.location.search);
      const rawView = params.get("view") as NavView | null;
      const validViews: NavView[] = [
        "extract",
        "vault",
        "batch",
        "api",
        "security",
      ];
      const nextView: NavView =
        rawView && validViews.includes(rawView) ? rawView : "extract";
      const docId = params.get("doc");
      const batchId = params.get("batch");
      const from = params.get("from") as "batch" | "vault" | null;

      setView(nextView);
      setSelectedBatchId(batchId);
      setReturnSource(from === "batch" || from === "vault" ? from : null);

      if (docId) {
        try {
          const res = await fetch(`/api/v1/documents/${docId}`);
          if (res.ok) {
            const data = (await res.json()) as { document?: DocumentRecord };
            if (data.document) {
              setActiveDoc(data.document);
            }
          }
        } catch {
          // ignore
        }
      } else if (nextView !== "extract") {
        setActiveDoc(null);
      }
    };

    void syncFromUrl();
    const onPopState = () => {
      void syncFromUrl();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Upload options
  const [docTypeHint, setDocTypeHint] = useState("auto");
  const [languageHint, setLanguageHint] = useState("auto");
  const [zeroRetention, setZeroRetention] = useState(false);
  const [piiRedacted, setPiiRedacted] = useState(false);
  const [vaultPassphrase, setVaultPassphrase] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Vault filter
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");

  const refreshHealth = useCallback(async () => {
    const res = await fetch("/api/v1/health");
    if (res.ok) {
      setHealth((await res.json()) as HealthResponse);
    }
  }, []);

  const refreshDocuments = useCallback(async () => {
    const res = await fetch("/api/v1/documents?limit=100");
    if (res.ok) {
      const data = (await res.json()) as { documents: DocumentRecord[] };
      setDocuments(data.documents);
    }
  }, []);

  const refreshAll = useCallback(() => {
    void refreshHealth();
    void refreshDocuments();
  }, [refreshHealth, refreshDocuments]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const handleUploadFile = async (file: File, overrideHint?: string) => {
    setUploading(true);
    setUploadError(null);
    try {
      setUploadStatus("Computing browser SHA-256 fingerprint...");
      const localHash = await computeFileSha256(file);
      const isPdf =
        file.type === "application/pdf" ||
        file.name.toLowerCase().endsWith(".pdf");

      if (isPdf) {
        // Render every PDF page locally into compact JPEGs (~200-400 KB/page)
        // and extract page-by-page so free-tier AI token/size limits are never exceeded.
        const pages = await renderPdfToPageImages(file, (p, total) => {
          setUploadStatus(`Rendering PDF page ${p} of ${total} locally…`);
        });

        const pageResults: Array<{
          pageNumber: number;
          result: ExtractionResult;
        }> = [];

        for (const page of pages) {
          setUploadStatus(
            `Extracting page ${page.pageNumber} of ${page.totalPages} with Gemini Vision…`
          );

          const extractSinglePage = async (): Promise<ExtractionResult> => {
            const pageFd = new FormData();
            pageFd.append(
              "file",
              new File([page.blob], page.fileName, { type: page.mimeType })
            );
            pageFd.append("pageNumber", String(page.pageNumber));
            pageFd.append("totalPages", String(page.totalPages));
            pageFd.append("documentTypeHint", overrideHint || docTypeHint);
            pageFd.append("languageHint", languageHint);

            const pageRes = await fetch("/api/v1/extract/page", {
              method: "POST",
              body: pageFd,
            });

            const ct = pageRes.headers.get("content-type") || "";
            if (!pageRes.ok || !ct.includes("ndjson") || !pageRes.body) {
              const { data: pageData, error: pageErr } =
                await parseApiResponse<{
                  extraction?: ExtractionResult;
                  error?: string;
                }>(pageRes);
              if (pageErr || !pageData?.extraction) {
                throw new Error(pageErr || "Extraction failed.");
              }
              return pageData.extraction;
            }

            const reader = pageRes.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let finalExtraction: ExtractionResult | null = null;

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() || "";
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                const evt = JSON.parse(trimmed) as {
                  type?: string;
                  chars?: number;
                  extraction?: ExtractionResult;
                  error?: string;
                };
                if (evt.type === "progress" && evt.chars) {
                  setUploadStatus(
                    `Extracting page ${page.pageNumber} of ${page.totalPages} (${evt.chars.toLocaleString()} chars)…`
                  );
                } else if (evt.type === "result" && evt.extraction) {
                  finalExtraction = evt.extraction;
                } else if (evt.type === "error") {
                  throw new Error(evt.error || "Page extraction failed.");
                }
              }
            }

            if (!finalExtraction) {
              throw new Error("Stream ended before extraction completed.");
            }
            return finalExtraction;
          };

          let pageExtraction: ExtractionResult;
          try {
            pageExtraction = await extractSinglePage();
          } catch {
            // One automatic retry on transient timeout/network hiccup
            setUploadStatus(
              `Retrying page ${page.pageNumber} of ${page.totalPages}…`
            );
            try {
              pageExtraction = await extractSinglePage();
            } catch (retryErr) {
              throw new Error(
                `Page ${page.pageNumber}/${page.totalPages}: ${
                  retryErr instanceof Error
                    ? retryErr.message
                    : "Extraction failed."
                }`
              );
            }
          }

          pageResults.push({
            pageNumber: page.pageNumber,
            result: pageExtraction,
          });
        }

        const mergedExtraction = mergePageExtractions(pageResults, file.name);

        let uploadId: string | undefined;
        let totalChunks: number | undefined;
        if (!zeroRetention) {
          const uploaded = await uploadFileInChunks(file, (part, total) => {
            setUploadStatus(
              `Archiving encrypted PDF in vault (${part}/${total})…`
            );
          });
          uploadId = uploaded.uploadId;
          totalChunks = uploaded.totalChunks;
        }

        setUploadStatus(
          `Sealing ${pages.length}-page extraction (${localHash.slice(0, 10)}…)…`
        );
        const finRes = await fetch("/api/v1/extract/finalize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: file.name,
            mimeType: "application/pdf",
            fileSize: file.size,
            contentSha256: localHash,
            uploadId,
            totalChunks,
            zeroRetention,
            piiRedacted,
            clientSideEncrypted: Boolean(vaultPassphrase),
            extraction: mergedExtraction,
          }),
        });

        const { data: finData, error: finErr } = await parseApiResponse<{
          document?: DocumentRecord;
          error?: string;
        }>(finRes);
        if (finErr || !finData?.document) {
          throw new Error(finErr || "Failed to finalize PDF extraction.");
        }

        if (!zeroRetention) {
          const objUrl = URL.createObjectURL(file);
          setLocalPreviewUrls((prev) => ({
            ...prev,
            [finData.document!.id]: objUrl,
          }));
        }
        setActiveDoc(finData.document);
        navigateTo(
          { view: "extract", docId: finData.document.id, batchId: null, from: null },
          true
        );
        refreshAll();
        return;
      }

      // Compress large raster images so high-res phone photos never exceed AI token/size limits
      const uploadTarget = await compressImageForExtraction(file);

      let res: Response;
      if (uploadTarget.size > CHUNK_THRESHOLD_BYTES) {
        const uploaded = await uploadFileInChunks(uploadTarget, (part, total) => {
          setUploadStatus(
            `Uploading large file in chunks (${part}/${total})…`
          );
        });
        setUploadStatus(
          `Encrypting (${localHash.slice(0, 10)}…) & extracting structured data...`
        );
        res = await fetch("/api/v1/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            uploadId: uploaded.uploadId,
            totalChunks: uploaded.totalChunks,
            fileName: file.name,
            mimeType: uploadTarget.type || file.type,
            documentTypeHint: overrideHint || docTypeHint,
            languageHint,
            zeroRetention,
            piiRedacted,
            clientSideEncrypted: Boolean(vaultPassphrase),
          }),
        });
      } else {
        setUploadStatus(
          `Encrypting (${localHash.slice(0, 10)}…) & extracting structured data...`
        );

        const fd = new FormData();
        fd.append("file", uploadTarget, file.name);
        fd.append("documentTypeHint", overrideHint || docTypeHint);
        fd.append("languageHint", languageHint);
        fd.append("zeroRetention", String(zeroRetention));
        fd.append("piiRedacted", String(piiRedacted));
        fd.append("clientSideEncrypted", String(Boolean(vaultPassphrase)));

        res = await fetch("/api/v1/extract", { method: "POST", body: fd });
      }

      const { data, error } = await parseApiResponse<{
        document?: DocumentRecord;
        error?: string;
      }>(res);
      if (error || !data?.document) {
        throw new Error(error || "Document extraction failed.");
      }

      if (!zeroRetention) {
        const objUrl = URL.createObjectURL(file);
        setLocalPreviewUrls((prev) => ({
          ...prev,
          [data.document!.id]: objUrl,
        }));
      }
      setActiveDoc(data.document);
      navigateTo(
        { view: "extract", docId: data.document.id, batchId: null, from: null },
        true
      );
      refreshAll();
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to process document."
      );
    } finally {
      setUploading(false);
      setUploadStatus(null);
    }
  };

  const handleRunSample = async (sample: (typeof SAMPLE_CARDS)[number]) => {
    setUploadError(null);
    setUploading(true);
    setUploadStatus(`Loading sample: ${sample.title}...`);
    try {
      const res = await fetch(sample.url);
      const blob = await res.blob();
      const file = new File([blob], sample.fileName, { type: "image/svg+xml" });
      await handleUploadFile(file, sample.hint);
    } catch {
      setUploadError("Could not load sample document.");
      setUploading(false);
      setUploadStatus(null);
    }
  };

  const filteredDocs = documents.filter((d) => {
    if (typeFilter !== "all" && d.documentType !== typeFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = d.fileName.toLowerCase().includes(q);
      const matchTitle = d.extraction?.title.toLowerCase().includes(q);
      const matchLang = d.detectedLanguages.join(" ").toLowerCase().includes(q);
      return matchName || matchTitle || matchLang;
    }
    return true;
  });

  const navItems: Array<{
    id: NavView;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    { id: "extract", label: "Extract & Preview", icon: FileSearch },
    {
      id: "vault",
      label: "Document Vault",
      icon: FolderLock,
      badge: health?.metrics.totalDocuments || 0,
    },
    {
      id: "batch",
      label: "Batch Queue",
      icon: FileStack,
      badge: health?.metrics.totalBatches || 0,
    },
    { id: "api", label: "API & Services", icon: Code2 },
    { id: "security", label: "Security & Brand", icon: ShieldCheck },
  ];

  return (
    <div className="min-h-screen flex bg-[#FAF8F4] text-[#141A23]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-68 shrink-0 border-r border-[#E5DFD3] bg-white/90 sticky top-0 h-screen">
        <div className="p-5 border-b border-[#E5DFD3]">
          <KagojWordmark />
        </div>

        <nav className="flex-1 p-3.5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() =>
                  navigateTo({
                    view: item.id,
                    batchId: item.id === "batch" ? selectedBatchId : null,
                  })
                }
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                  active
                    ? "bg-[#141A23] text-[#FAF8F4] shadow-xs"
                    : "text-[#57534E] hover:bg-[#FAF8F4] hover:text-[#141A23]"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`w-4 h-4 ${active ? "text-teal-300" : "text-[#78716C]"}`}
                  />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                      active
                        ? "bg-white/15 text-teal-200"
                        : "bg-[#F3EFE6] text-[#57534E]"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Live Vault Card */}
        <div className="p-4 m-3.5 rounded-2xl bg-[#141A23] text-[#FAF8F4] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-teal-300">
              <Lock className="w-3.5 h-3.5" />
              AES-256-GCM Vault
            </span>
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            Envelope encryption active. Zero plaintext stored on disk.
          </p>
          <div className="px-2.5 py-1.5 rounded-lg bg-white/8 font-mono text-[10px] text-slate-300 flex items-center justify-between">
            <span>KEK ID</span>
            <span className="text-teal-300">
              {health?.vault.keyFingerprint || "LOADING..."}
            </span>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-white h-full p-5 flex flex-col justify-between shadow-xl">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <KagojWordmark compact />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-[#FAF8F4]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = view === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        navigateTo({
                          view: item.id,
                          batchId: item.id === "batch" ? selectedBatchId : null,
                        });
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold ${
                        active
                          ? "bg-[#141A23] text-white"
                          : "text-[#57534E] hover:bg-[#FAF8F4]"
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-[#FAF8F4]/90 backdrop-blur-md border-b border-[#E5DFD3] px-5 lg:px-8 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl border border-[#E5DFD3] bg-white"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div>
              <h1 className="font-serif text-lg font-bold text-[#141A23]">
                {navItems.find((n) => n.id === view)?.label}
              </h1>
              <p className="text-[11px] text-[#78716C] hidden sm:block">
                Multilingual handwriting, prescriptions, halkhata ledgers &amp;
                PDF intelligence
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {health && (
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold border ${
                  health.extraction.configured
                    ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                    : "bg-amber-50 text-amber-900 border-amber-200"
                }`}
                title={
                  health.extraction.configured
                    ? `Live Gemini Vision (${health.extraction.model})`
                    : "Set GEMINI_API_KEY in .env.local to switch from Demo OCR to Live Gemini Vision"
                }
              >
                <Sparkles className="w-3.5 h-3.5" />
                {health.extraction.configured
                  ? `Gemini Live (${health.extraction.model})`
                  : "Demo OCR Ready"}
              </span>
            )}
            <span className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold bg-white border border-[#E5DFD3] text-[#141A23]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#0F766E]" />
              Zero-Leak E2EE
            </span>
          </div>
        </header>

        {/* Page Body */}
        <main className="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto space-y-6">
          {view === "extract" && (
            <>
              {/* Upload Studio */}
              <div className="bg-white rounded-2xl border border-[#E5DFD3] p-6 shadow-xs space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="max-w-xl">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                      <Sparkles className="w-3.5 h-3.5" />
                      Universal Paper-to-System Extraction
                    </span>
                    <h2 className="font-serif text-2xl font-bold text-[#141A23] mt-1">
                      Upload any handwritten document, prescription, or halkhata
                    </h2>
                    <p className="text-xs text-[#57534E] mt-1 leading-relaxed">
                      Kagoj automatically identifies the document type and
                      language (Bangla, English, Hindi, Arabic, and more),
                      extracts structured tables &amp; fields, and seals every
                      byte with AES-256-GCM encryption.
                    </p>
                  </div>

                  {/* Quick Metrics */}
                  {health && (
                    <div className="flex items-center gap-3">
                      <div className="px-3.5 py-2 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3] text-center">
                        <p className="font-serif text-lg font-bold text-[#141A23]">
                          {health.metrics.totalDocuments}
                        </p>
                        <p className="text-[10px] font-semibold uppercase text-[#78716C]">
                          Sealed Docs
                        </p>
                      </div>
                      <div className="px-3.5 py-2 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3] text-center">
                        <p className="font-serif text-lg font-bold text-[#0F766E]">
                          {health.metrics.avgConfidence > 0
                            ? `${Math.round(health.metrics.avgConfidence * 100)}%`
                            : "—"}
                        </p>
                        <p className="text-[10px] font-semibold uppercase text-[#78716C]">
                          Avg Conf.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Dropzone */}
                <label
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    const dropped = e.dataTransfer.files?.[0];
                    if (dropped) void handleUploadFile(dropped);
                  }}
                  className={`block border-2 border-dashed rounded-2xl p-8 text-center transition cursor-pointer ${
                    dragOver
                      ? "border-[#0F766E] bg-[#0F766E]/6"
                      : "border-[#D6CFC2] hover:border-[#0F766E] bg-[#FAF8F4]/70"
                  }`}
                >
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    disabled={uploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadFile(f);
                      e.target.value = "";
                    }}
                  />
                  {uploading ? (
                    <div className="space-y-2 py-2">
                      <Loader2 className="w-8 h-8 mx-auto text-[#0F766E] animate-spin" />
                      <p className="text-sm font-bold text-[#141A23]">
                        {uploadStatus || "Encrypting & Extracting..."}
                      </p>
                      <p className="text-xs text-[#78716C]">
                        Protected by AES-256-GCM envelope encryption
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="w-12 h-12 mx-auto rounded-2xl bg-[#141A23] text-[#FAF8F4] flex items-center justify-center mb-3 shadow-xs">
                        <Upload className="w-5 h-5 text-teal-300" />
                      </div>
                      <p className="text-sm font-bold text-[#141A23]">
                        Drop an Image or PDF here, or click to upload
                      </p>
                      <p className="text-xs text-[#78716C] mt-1">
                        Supports PNG, JPG, WEBP, SVG &amp; multi-page PDF up to
                        25 MB · Need multiple files?{" "}
                        <span
                          onClick={(e) => {
                            e.preventDefault();
                            navigateTo({ view: "batch", batchId: selectedBatchId });
                          }}
                          className="text-[#0F766E] font-semibold underline"
                        >
                          Open Batch Queue
                        </span>
                      </p>
                    </>
                  )}
                </label>

                {/* Controls Row */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <select
                      value={docTypeHint}
                      onChange={(e) => setDocTypeHint(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-[#E5DFD3] bg-white text-xs font-medium text-[#141A23] focus:outline-none focus:border-[#0F766E]"
                      aria-label="Document type hint"
                    >
                      <option value="auto">Type: Auto-Detect</option>
                      <option value="prescription">Doctor Prescription (Rx)</option>
                      <option value="halkhata">Bengali Halkhata Ledger</option>
                      <option value="handwritten_note">Handwritten Note</option>
                      <option value="invoice_receipt">Invoice / Receipt</option>
                    </select>

                    <select
                      value={languageHint}
                      onChange={(e) => setLanguageHint(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-[#E5DFD3] bg-white text-xs font-medium text-[#141A23] focus:outline-none focus:border-[#0F766E]"
                      aria-label="Language hint"
                    >
                      <option value="auto">Language: Auto (Any Script)</option>
                      <option value="Bangla and English">Bangla + English</option>
                      <option value="English">English</option>
                      <option value="Hindi">Hindi (हिन्दी)</option>
                      <option value="Arabic">Arabic / Urdu</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#141A23] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={zeroRetention}
                        onChange={(e) => setZeroRetention(e.target.checked)}
                        className="accent-[#C2410C]"
                      />
                      <Flame className="w-3.5 h-3.5 text-[#C2410C]" />
                      Zero-Retention (Shred File)
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#141A23] cursor-pointer">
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

                {uploadError && (
                  <div className="px-4 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-800">
                    {uploadError}
                  </div>
                )}

                {/* 1-Click Sample Documents */}
                <div className="pt-3 border-t border-[#E5DFD3]">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#78716C] mb-2.5">
                    Try Instant Sample Documents (1-Click Extract &amp; Preview)
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {SAMPLE_CARDS.map((sample) => {
                      const Icon = sample.icon;
                      return (
                        <button
                          key={sample.id}
                          type="button"
                          disabled={uploading}
                          onClick={() => void handleRunSample(sample)}
                          className="text-left p-3.5 rounded-xl border border-[#E5DFD3] bg-[#FAF8F4]/60 hover:bg-white hover:border-[#0F766E] hover:shadow-xs transition flex items-start gap-3 disabled:opacity-50 cursor-pointer"
                        >
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${sample.accent}`}
                          >
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#141A23]">
                              {sample.title}
                            </p>
                            <p className="text-[11px] text-[#78716C] mt-0.5 leading-snug">
                              {sample.subtitle}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Active Split-Pane Previewer */}
              {activeDoc && (
                <div className="space-y-3">
                  {(returnSource === "batch" || activeDoc.batchId) && (
                    <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-white border border-[#E5DFD3] shadow-xs">
                      <button
                        type="button"
                        onClick={() =>
                          navigateTo({
                            view: "batch",
                            batchId: activeDoc.batchId || selectedBatchId,
                            docId: null,
                            from: null,
                          })
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F766E] hover:text-[#141A23] transition cursor-pointer"
                      >
                        <ArrowLeft className="w-4 h-4" />
                        Back to Batch Preview
                      </button>
                      <span className="text-[11px] font-mono text-[#78716C]">
                        Batch: {activeDoc.batchId || selectedBatchId}
                      </span>
                    </div>
                  )}
                  <DocumentPreviewer
                    document={activeDoc}
                    localPreviewUrl={localPreviewUrls[activeDoc.id]}
                    vaultPassphrase={vaultPassphrase}
                    onUpdated={(updated) => {
                      setActiveDoc(updated);
                      refreshAll();
                    }}
                    onDeleted={(id) => {
                      if (activeDoc.id === id) {
                        setActiveDoc(null);
                        navigateTo({ view: "extract", docId: null }, true);
                      }
                      refreshAll();
                    }}
                  />
                </div>
              )}
            </>
          )}

          {view === "vault" && (
            <div className="space-y-6">
              <div className="bg-white rounded-2xl border border-[#E5DFD3] p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="relative flex-1 min-w-[220px] max-w-md">
                    <Search className="w-4 h-4 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search encrypted documents by name, title, or language..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E5DFD3] text-xs focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>
                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-[#E5DFD3] text-xs font-medium bg-white"
                  >
                    <option value="all">All Categories</option>
                    <option value="prescription">Prescriptions</option>
                    <option value="halkhata">Halkhata Ledgers</option>
                    <option value="handwritten_note">Handwritten Notes</option>
                    <option value="invoice_receipt">Invoices &amp; Receipts</option>
                    <option value="general_document">General Documents</option>
                  </select>
                </div>

                {filteredDocs.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#78716C]">
                    <FileText className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    No documents in your encrypted vault yet. Upload one from
                    Extract &amp; Preview.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {filteredDocs.map((doc) => {
                      const selected = activeDoc?.id === doc.id;
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => {
                            setActiveDoc(doc);
                            navigateTo(
                              { view: "vault", docId: doc.id, from: "vault" },
                              false
                            );
                          }}
                          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
                            selected
                              ? "border-[#0F766E] bg-[#0F766E]/5 shadow-xs"
                              : "border-[#E5DFD3] bg-white hover:border-[#0F766E]/50"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-xs font-bold text-[#141A23] truncate">
                              {doc.extraction?.title || doc.fileName}
                            </p>
                            {doc.verified && (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            )}
                          </div>
                          <p className="text-[11px] text-[#78716C] mt-1 truncate">
                            {doc.extraction?.documentTypeLabel || doc.mimeType}
                          </p>
                          <div className="mt-3 flex items-center justify-between text-[10px] font-mono text-[#78716C]">
                            <span>
                              {doc.overallConfidence
                                ? `${Math.round(doc.overallConfidence * 100)}% conf`
                                : doc.status}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[#0F766E]">
                              <Lock className="w-3 h-3" />
                              AES-256
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {activeDoc && (
                <DocumentPreviewer
                  document={activeDoc}
                  localPreviewUrl={localPreviewUrls[activeDoc.id]}
                  vaultPassphrase={vaultPassphrase}
                  onUpdated={(updated) => {
                    setActiveDoc(updated);
                    refreshAll();
                  }}
                  onDeleted={(id) => {
                    if (activeDoc.id === id) setActiveDoc(null);
                    refreshAll();
                  }}
                />
              )}
            </div>
          )}

          {view === "batch" && (
            <BatchCenter
              selectedBatchId={selectedBatchId}
              onSelectBatch={(batchId) =>
                navigateTo({ view: "batch", batchId })
              }
              onOpenDocument={(doc, batchId) => {
                setActiveDoc(doc);
                navigateTo({
                  view: "extract",
                  docId: doc.id,
                  batchId: batchId || doc.batchId || selectedBatchId,
                  from: "batch",
                });
              }}
              onRefreshGlobal={refreshAll}
            />
          )}

          {view === "api" && <ApiServiceHub />}

          {view === "security" && (
            <SecurityBrandHub
              vaultInfo={health?.vault ?? null}
              vaultPassphrase={vaultPassphrase}
              onVaultPassphraseChange={setVaultPassphrase}
            />
          )}
        </main>
      </div>
    </div>
  );
}

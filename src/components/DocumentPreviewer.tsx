"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Flame,
  Languages,
  Lock,
  RotateCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { DocumentRecord, ExtractionResult } from "@/lib/types";
import { sealJsonInBrowser } from "@/lib/security/client-crypto";

interface DocumentPreviewerProps {
  document: DocumentRecord;
  localPreviewUrl?: string;
  onUpdated: (doc: DocumentRecord) => void;
  onDeleted: (id: string) => void;
  vaultPassphrase?: string;
}

type PreviewTab = "structured" | "transcript" | "json" | "security";

function escapeCsv(val: string): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function DocumentPreviewer({
  document: doc,
  localPreviewUrl,
  onUpdated,
  onDeleted,
  vaultPassphrase,
}: DocumentPreviewerProps) {
  const [activeTab, setActiveTab] = useState<PreviewTab>("structured");
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [editable, setEditable] = useState<ExtractionResult | null>(
    doc.extraction
  );
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setEditable(doc.extraction);
    setZoom(1);
    setRotation(0);
  }, [doc.id, doc.extraction]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  };

  const isPdf = doc.mimeType === "application/pdf";
  const fileUrl = localPreviewUrl || `/api/v1/documents/${doc.id}/file`;

  const handleFieldChange = (idx: number, value: string) => {
    if (!editable) return;
    const nextFields = editable.fields.map((f, i) =>
      i === idx ? { ...f, value } : f
    );
    setEditable({ ...editable, fields: nextFields });
  };

  const handleCellChange = (rowIdx: number, col: string, value: string) => {
    if (!editable) return;
    const nextRows = editable.lineItems.map((row, i) =>
      i === rowIdx
        ? { ...row, columns: { ...row.columns, [col]: value } }
        : row
    );
    setEditable({ ...editable, lineItems: nextRows });
  };

  const handleSaveAndVerify = async () => {
    if (!editable) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/v1/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extraction: editable, verified: true }),
      });
      if (!res.ok) throw new Error("Failed to save edits");
      const data = (await res.json()) as { document: DocumentRecord };
      onUpdated(data.document);
      showToast("Saved & re-encrypted with AES-256-GCM");
    } catch {
      showToast("Could not save changes.");
    } finally {
      setSaving(false);
    }
  };

  const handleShredDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/documents/${doc.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        onDeleted(doc.id);
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyJson = async () => {
    if (!editable) return;
    await navigator.clipboard.writeText(JSON.stringify(editable, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadJson = () => {
    if (!editable) return;
    const blob = new Blob([JSON.stringify(editable, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = `${doc.fileName.replace(/\.[^.]+$/, "")}-kagoj.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadCsv = () => {
    if (!editable) return;
    const lines: string[] = [];
    lines.push("Section,Key/Column,Value,Confidence");
    for (const f of editable.fields) {
      lines.push(
        [
          "Field",
          escapeCsv(f.label),
          escapeCsv(f.value),
          `${Math.round(f.confidence * 100)}%`,
        ].join(",")
      );
    }
    if (editable.lineItems.length > 0 && editable.lineItemsHeader.length > 0) {
      lines.push("");
      lines.push(editable.lineItemsHeader.map(escapeCsv).join(","));
      for (const row of editable.lineItems) {
        lines.push(
          editable.lineItemsHeader
            .map((h) => escapeCsv(row.columns[h] || ""))
            .join(",")
        );
      }
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = `${doc.fileName.replace(/\.[^.]+$/, "")}-kagoj.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadEncryptedBundle = async () => {
    if (!editable) return;
    const pass =
      vaultPassphrase ||
      window.prompt(
        "Enter a passphrase to encrypt this .kagoj.enc.json bundle in your browser (AES-256-GCM):"
      );
    if (!pass) return;
    const sealed = await sealJsonInBrowser(
      { documentId: doc.id, fileName: doc.fileName, extraction: editable },
      pass
    );
    const blob = new Blob([JSON.stringify(sealed, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = `${doc.fileName.replace(/\.[^.]+$/, "")}.kagoj.enc.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Client-side AES-256-GCM bundle downloaded");
  };

  const confidencePct = Math.round(
    (editable?.overallConfidence ?? doc.overallConfidence ?? 0) * 100
  );

  return (
    <div className="bg-white rounded-2xl border border-[#E5DFD3] shadow-xs overflow-hidden">
      {/* Top Preview Action Bar */}
      <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#FAF8F4]/70 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-serif text-lg font-bold text-[#141A23] truncate max-w-md">
              {editable?.title || doc.fileName}
            </h3>
            {editable?.documentTypeLabel && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#0F766E]/10 text-[#0F766E] border border-[#0F766E]/20">
                <Sparkles className="w-3 h-3" />
                {editable.documentTypeLabel}
              </span>
            )}
            {doc.verified && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 className="w-3 h-3" />
                Verified
              </span>
            )}
            {doc.encryption.zeroRetention && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-[#C2410C]/10 text-[#C2410C] border border-[#C2410C]/20">
                <Flame className="w-3 h-3" />
                Zero-Retention
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-3 text-xs text-[#78716C] flex-wrap">
            <span className="font-mono">{doc.id}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1">
              <Languages className="w-3.5 h-3.5 text-[#0F766E]" />
              {(editable?.detectedLanguages || doc.detectedLanguages).join(", ") ||
                "Auto"}
            </span>
            <span>·</span>
            <span>
              Confidence:{" "}
              <strong className="text-[#141A23]">{confidencePct}%</strong>
            </span>
            {editable && (
              <>
                <span>·</span>
                <span className="font-mono text-[11px]">
                  {editable.provider === "gemini" ? "Gemini Vision" : "Demo OCR"}{" "}
                  ({editable.processingMs}ms)
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {toast && (
            <span className="text-xs font-medium text-[#0F766E] bg-[#0F766E]/10 px-2.5 py-1 rounded-lg">
              {toast}
            </span>
          )}
          <button
            type="button"
            onClick={handleDownloadJson}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#E5DFD3] bg-white text-[#141A23] hover:bg-[#FAF8F4] transition cursor-pointer"
          >
            <FileJson className="w-3.5 h-3.5 text-[#0F766E]" />
            JSON
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#E5DFD3] bg-white text-[#141A23] hover:bg-[#FAF8F4] transition cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#0F766E]" />
            CSV
          </button>
          <button
            type="button"
            onClick={handleDownloadEncryptedBundle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#141A23]/15 bg-[#141A23] text-[#FAF8F4] hover:bg-[#1E293B] transition cursor-pointer"
            title="Download client-side AES-256-GCM encrypted bundle"
          >
            <Lock className="w-3.5 h-3.5 text-teal-300" />
            E2EE Bundle
          </button>
        </div>
      </div>

      {/* Split-Pane Body */}
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[620px]">
        {/* Left Pane: Original Document Viewer */}
        <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-[#E5DFD3] bg-[#F3EFE6]/60 flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#E5DFD3] bg-white/80 flex items-center justify-between">
            <span className="text-xs font-semibold text-[#57534E] flex items-center gap-1.5 truncate">
              <ShieldCheck className="w-4 h-4 text-[#0F766E] shrink-0" />
              <span className="truncate">{doc.fileName}</span>
            </span>
            {!doc.encryption.fileShredded && !isPdf && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, z - 0.15))}
                  className="p-1.5 rounded-md hover:bg-[#F3EFE6] text-[#57534E] cursor-pointer"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-mono text-[#57534E] w-10 text-center">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.5, z + 0.15))}
                  className="p-1.5 rounded-md hover:bg-[#F3EFE6] text-[#57534E] cursor-pointer"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="p-1.5 rounded-md hover:bg-[#F3EFE6] text-[#57534E] cursor-pointer"
                  aria-label="Rotate document"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-auto p-4 flex items-center justify-center paper-grid min-h-[380px]">
            {doc.encryption.fileShredded ? (
              <div className="max-w-xs text-center p-6 rounded-2xl bg-white border border-[#E5DFD3] shadow-xs">
                <div className="w-12 h-12 mx-auto rounded-full bg-[#C2410C]/10 text-[#C2410C] flex items-center justify-center mb-3">
                  <Flame className="w-6 h-6" />
                </div>
                <h4 className="font-serif font-bold text-[#141A23]">
                  Source File Shredded
                </h4>
                <p className="text-xs text-[#57534E] mt-1.5 leading-relaxed">
                  Zero-Retention mode was enabled. The raw image/PDF was
                  processed in memory and never persisted to disk.
                </p>
                <div className="mt-3 px-2.5 py-1.5 rounded-lg bg-[#FAF8F4] border border-[#E5DFD3] font-mono text-[10px] text-[#57534E] break-all">
                  SHA-256: {doc.encryption.contentSha256.slice(0, 24)}…
                </div>
              </div>
            ) : isPdf ? (
              <iframe
                src={fileUrl}
                title={doc.fileName}
                className="w-full h-[540px] rounded-xl border border-[#E5DFD3] bg-white"
              />
            ) : (
              <div className="overflow-auto max-h-[560px] w-full flex items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={fileUrl}
                  alt={doc.fileName}
                  style={{
                    transform: `scale(${zoom}) rotate(${rotation}deg)`,
                    transition: "transform 160ms ease",
                  }}
                  className="max-w-full max-h-[520px] rounded-xl shadow-md border border-[#E5DFD3] bg-white object-contain"
                />
              </div>
            )}
          </div>
        </div>

        {/* Right Pane: Structured Extraction Preview & Verification */}
        <div className="lg:col-span-7 flex flex-col bg-white">
          {/* Sub-tabs */}
          <div className="px-4 pt-3 border-b border-[#E5DFD3] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "structured", label: "Structured Data", icon: FileText },
                  { id: "transcript", label: "Transcript", icon: Languages },
                  { id: "json", label: "System JSON", icon: Code2 },
                  { id: "security", label: "Vault Proof", icon: Lock },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition cursor-pointer ${
                      active
                        ? "border-[#0F766E] text-[#0F766E]"
                        : "border-transparent text-[#78716C] hover:text-[#141A23]"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeTab === "structured" && editable && (
              <button
                type="button"
                onClick={handleSaveAndVerify}
                disabled={saving}
                className="mb-1.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#0F766E] text-white hover:bg-[#0D9488] disabled:opacity-60 transition cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? "Sealing..." : "Save & Verify"}
              </button>
            )}
          </div>

          {/* Tab Content */}
          <div className="p-5 flex-1 overflow-y-auto max-h-[580px] space-y-5">
            {!editable ? (
              <div className="text-center py-12 text-sm text-[#78716C]">
                {doc.status === "failed"
                  ? `Extraction failed: ${doc.errorMessage}`
                  : "Document is currently being extracted..."}
              </div>
            ) : activeTab === "structured" ? (
              <>
                {/* Executive Summary */}
                <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3]">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E] mb-1">
                    AI Summary
                  </p>
                  <p className="text-sm text-[#141A23] leading-relaxed">
                    {editable.summary}
                  </p>
                  {editable.translatedSummary && (
                    <p className="text-xs text-[#57534E] mt-2 pt-2 border-t border-[#E5DFD3]">
                      <strong>Translation / Context:</strong>{" "}
                      {editable.translatedSummary}
                    </p>
                  )}
                </div>

                {/* Warnings */}
                {editable.warnings.length > 0 && (
                  <div className="space-y-1.5">
                    {editable.warnings.map((w, i) => (
                      <div
                        key={i}
                        className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-amber-50/90 border border-amber-200/80 text-xs text-amber-900"
                      >
                        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Extracted Fields (Editable) */}
                <div>
                  <div className="flex items-center justify-between mb-2.5">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#57534E]">
                      Extracted Fields ({editable.fields.length})
                    </h4>
                    <span className="text-[11px] text-[#78716C]">
                      Click any value to edit before syncing
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {editable.fields.map((field, idx) => (
                      <div
                        key={`${field.key}-${idx}`}
                        className="p-3 rounded-xl border border-[#E5DFD3] bg-white hover:border-[#0F766E]/40 transition"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label className="text-[11px] font-semibold text-[#57534E] flex items-center gap-1.5">
                            {field.label}
                            {field.pii && (
                              <span className="px-1.5 py-0.2 rounded bg-[#C2410C]/10 text-[#C2410C] text-[9px] font-bold uppercase">
                                PII
                              </span>
                            )}
                          </label>
                          <span className="text-[10px] font-mono text-[#78716C]">
                            {Math.round(field.confidence * 100)}%
                          </span>
                        </div>
                        <input
                          type="text"
                          value={field.value}
                          onChange={(e) => handleFieldChange(idx, e.target.value)}
                          className="w-full text-sm font-medium text-[#141A23] bg-transparent border-b border-transparent focus:border-[#0F766E] focus:outline-none py-0.5"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Line Items / Ledger / Medications Table */}
                {editable.lineItems.length > 0 &&
                  editable.lineItemsHeader.length > 0 && (
                    <div>
                      <h4 className="text-xs font-bold uppercase tracking-wider text-[#57534E] mb-2.5">
                        Line Items / Structured Rows ({editable.lineItems.length})
                      </h4>
                      <div className="overflow-x-auto rounded-xl border border-[#E5DFD3]">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-[#FAF8F4] border-b border-[#E5DFD3]">
                              {editable.lineItemsHeader.map((col) => (
                                <th
                                  key={col}
                                  className="px-3 py-2.5 font-bold text-[#44403C] whitespace-nowrap"
                                >
                                  {col}
                                </th>
                              ))}
                              <th className="px-3 py-2.5 font-bold text-[#78716C] text-right">
                                Conf.
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#E5DFD3]">
                            {editable.lineItems.map((row, rowIdx) => (
                              <tr
                                key={row.id}
                                className="hover:bg-[#FAF8F4]/50 transition"
                              >
                                {editable.lineItemsHeader.map((col) => (
                                  <td key={col} className="px-2.5 py-2">
                                    <input
                                      type="text"
                                      value={row.columns[col] || ""}
                                      onChange={(e) =>
                                        handleCellChange(
                                          rowIdx,
                                          col,
                                          e.target.value
                                        )
                                      }
                                      className="w-full min-w-[90px] bg-transparent text-[#141A23] focus:bg-[#FAF8F4] focus:outline-none px-1 py-0.5 rounded"
                                    />
                                  </td>
                                ))}
                                <td className="px-3 py-2 text-right font-mono text-[11px] text-[#0F766E]">
                                  {Math.round(row.confidence * 100)}%
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
              </>
            ) : activeTab === "transcript" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#57534E]">
                    Original Script Transcription
                  </h4>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(editable.rawTranscript);
                      showToast("Transcript copied");
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy Text
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3] text-sm text-[#141A23] whitespace-pre-wrap font-sans leading-7">
                  {editable.rawTranscript || "No raw transcript available."}
                </pre>
              </div>
            ) : activeTab === "json" ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs text-[#57534E]">
                    Standardized JSON payload ready for ERP, EHR, or accounting
                    system ingestion.
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#141A23] text-white hover:bg-[#1E293B] cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy JSON
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-[#141A23] text-[#E2E8F0] font-mono text-xs overflow-x-auto leading-relaxed">
                  {JSON.stringify(editable, null, 2)}
                </pre>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-[#0F766E]/6 border border-[#0F766E]/20">
                  <div className="flex items-center gap-2 text-[#0F766E] font-semibold text-sm">
                    <ShieldCheck className="w-5 h-5" />
                    AES-256-GCM Envelope Encryption Verified
                  </div>
                  <p className="text-xs text-[#57534E] mt-1 leading-relaxed">
                    Both the binary file and extracted JSON are sealed with a
                    unique per-document 256-bit Data Encryption Key (DEK)
                    wrapped by the Kagoj Master Key Encryption Key (KEK).
                  </p>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl border border-[#E5DFD3]">
                    <dt className="text-[#78716C] font-medium">Cipher Suite</dt>
                    <dd className="font-mono font-semibold text-[#141A23] mt-1">
                      {doc.encryption.algorithm}
                    </dd>
                  </div>
                  <div className="p-3 rounded-xl border border-[#E5DFD3]">
                    <dt className="text-[#78716C] font-medium">
                      KEK Fingerprint
                    </dt>
                    <dd className="font-mono font-semibold text-[#0F766E] mt-1">
                      {doc.encryption.keyFingerprint}
                    </dd>
                  </div>
                  <div className="p-3 rounded-xl border border-[#E5DFD3] sm:col-span-2">
                    <dt className="text-[#78716C] font-medium">
                      Content SHA-256 Digest
                    </dt>
                    <dd className="font-mono text-[11px] text-[#141A23] mt-1 break-all">
                      {doc.encryption.contentSha256}
                    </dd>
                  </div>
                  <div className="p-3 rounded-xl border border-[#E5DFD3]">
                    <dt className="text-[#78716C] font-medium">
                      Zero-Retention Shred
                    </dt>
                    <dd className="font-semibold text-[#141A23] mt-1">
                      {doc.encryption.zeroRetention
                        ? "Active (Raw File Shredded)"
                        : "Encrypted Vault Storage"}
                    </dd>
                  </div>
                  <div className="p-3 rounded-xl border border-[#E5DFD3]">
                    <dt className="text-[#78716C] font-medium">
                      PII Redaction
                    </dt>
                    <dd className="font-semibold text-[#141A23] mt-1">
                      {doc.encryption.piiRedacted ? "Enabled" : "Off"}
                    </dd>
                  </div>
                </dl>

                <div className="pt-3 border-t border-[#E5DFD3] flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[#141A23]">
                      Cryptographic Shredding
                    </p>
                    <p className="text-[11px] text-[#78716C]">
                      Overwrites ciphertext bytes with random entropy before
                      permanently removing the record.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleShredDelete}
                    disabled={deleting}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#C2410C] text-white hover:bg-[#9A3412] disabled:opacity-60 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {deleting ? "Shredding..." : "Shred & Delete"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

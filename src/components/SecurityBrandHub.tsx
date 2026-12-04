"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  Key,
  Lock,
  Palette,
  RefreshCw,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import type { AuditLogRecord } from "@/lib/types";
import {
  sealJsonInBrowser,
  unsealJsonInBrowser,
  type ClientSealedBundle,
} from "@/lib/security/client-crypto";

interface SecurityBrandHubProps {
  vaultInfo: {
    algorithm: string;
    keyWrapping: string;
    keyFingerprint: string;
    keySource: string;
  } | null;
  vaultPassphrase: string;
  onVaultPassphraseChange: (val: string) => void;
}

const BRAND_COLORS = [
  { name: "Archival Ink", hex: "#141A23", role: "Primary Typography & Vault" },
  { name: "Precision Teal", hex: "#0F766E", role: "Intelligence & Actions" },
  { name: "Halkhata Vermilion", hex: "#C2410C", role: "Seal Accent & Shredding" },
  { name: "Archival Ivory", hex: "#FAF8F4", role: "Paper Surface Canvas" },
];

export function SecurityBrandHub({
  vaultInfo,
  vaultPassphrase,
  onVaultPassphraseChange,
}: SecurityBrandHubProps) {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [sampleSealed, setSampleSealed] = useState<ClientSealedBundle | null>(
    null
  );
  const [unsealStatus, setUnsealStatus] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    const res = await fetch("/api/v1/audit?limit=40");
    if (res.ok) {
      const data = (await res.json()) as { logs: AuditLogRecord[] };
      setLogs(data.logs);
    }
  }, []);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const handleTestClientCrypto = async () => {
    const pass = vaultPassphrase.trim() || "kagoj-zero-leak-demo";
    const sealed = await sealJsonInBrowser(
      {
        message: "Verified client-side Web Crypto AES-256-GCM encryption",
        timestamp: new Date().toISOString(),
      },
      pass
    );
    setSampleSealed(sealed);
    const unsealed = await unsealJsonInBrowser<{ message: string }>(sealed, pass);
    setUnsealStatus(`Verified round-trip: "${unsealed.message}"`);
  };

  return (
    <div className="space-y-6">
      {/* Zero-Leak Cryptography Architecture */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-[#E5DFD3] p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#0F766E]" />
            <h2 className="font-serif text-xl font-bold text-[#141A23]">
              Zero-Leak End-to-End Encryption Vault
            </h2>
          </div>
          <p className="text-xs text-[#57534E] leading-relaxed">
            Kagoj enforces defense-in-depth envelope encryption so sensitive
            prescriptions, halkhata ledgers, and personal handwritten notes
            never leak — at rest, in memory, or in logs.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3]">
              <p className="font-bold text-[#141A23]">
                1. Envelope AES-256-GCM
              </p>
              <p className="text-[#57534E] mt-1">
                Every document &amp; extracted JSON gets a unique 256-bit DEK
                wrapped by the KEK ({vaultInfo?.keyFingerprint || "ACTIVE"}).
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3]">
              <p className="font-bold text-[#141A23]">
                2. Zero-Retention Shredding
              </p>
              <p className="text-[#57534E] mt-1">
                Optional Shred-After-Extract mode never writes raw files to
                disk; deleted blobs are overwritten with random entropy.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3]">
              <p className="font-bold text-[#141A23]">
                3. Automatic PII Redaction
              </p>
              <p className="text-[#57534E] mt-1">
                Mask patient names, phone numbers, emails, and IDs before
                storing or returning API payloads.
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3]">
              <p className="font-bold text-[#141A23]">
                4. Zero-Content Audit Logs
              </p>
              <p className="text-[#57534E] mt-1">
                Every decryption, API call, and shred event is logged without
                ever recording plaintext document content.
              </p>
            </div>
          </div>
        </div>

        {/* Client-Side Web Crypto Passphrase Control */}
        <div className="lg:col-span-5 bg-[#141A23] text-[#FAF8F4] rounded-2xl p-6 shadow-xs flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-teal-300">
              <Key className="w-4 h-4" />
              <span className="text-xs font-bold uppercase tracking-wider">
                Client-Side E2EE Vault Key
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Set an optional browser-only passphrase (PBKDF2 150k +
              AES-256-GCM) to export zero-knowledge{" "}
              <code className="text-teal-300">.kagoj.enc.json</code> bundles
              that never expose your key to any server.
            </p>
            <input
              type="password"
              value={vaultPassphrase}
              onChange={(e) => onVaultPassphraseChange(e.target.value)}
              placeholder="Enter local E2EE passphrase..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-white/10 border border-white/15 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-teal-400"
            />
            <button
              type="button"
              onClick={handleTestClientCrypto}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#0F766E] text-white hover:bg-[#0D9488] cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              Verify Browser AES-256-GCM
            </button>
          </div>

          {unsealStatus && (
            <div className="p-3 rounded-xl bg-white/8 border border-teal-500/30 text-[11px] space-y-1">
              <p className="text-teal-300 font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {unsealStatus}
              </p>
              {sampleSealed && (
                <p className="font-mono text-[10px] text-slate-400 truncate">
                  Ciphertext: {sampleSealed.ciphertext.slice(0, 48)}…
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Kagoj Brand Kit & Logos */}
      <div className="bg-white rounded-2xl border border-[#E5DFD3] p-6 shadow-xs space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl font-bold text-[#141A23] flex items-center gap-2">
              <Palette className="w-5 h-5 text-[#C2410C]" />
              Kagoj (কাগজ) Brand Identity &amp; Logos
            </h2>
            <p className="text-xs text-[#57534E] mt-0.5">
              Official brand assets combining folded archival paper, a
              handwriting nib keyhole vault, and the vermilion halkhata seal.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <a
              href="/brand/kagoj-mark.svg"
              download="kagoj-mark.svg"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#E5DFD3] hover:border-[#0F766E] text-[#141A23]"
            >
              <Download className="w-3.5 h-3.5 text-[#0F766E]" />
              SVG Mark
            </a>
            <a
              href="/brand/kagoj-wordmark.svg"
              download="kagoj-wordmark.svg"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#E5DFD3] hover:border-[#0F766E] text-[#141A23]"
            >
              <Download className="w-3.5 h-3.5 text-[#0F766E]" />
              Wordmark SVG
            </a>
            <a
              href="/brand/kagoj-logo.jpg"
              download="kagoj-logo.jpg"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#141A23] text-white hover:bg-[#0F766E]"
            >
              <Download className="w-3.5 h-3.5" />
              App Icon JPG
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-4 p-4 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3] flex flex-col items-center justify-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/brand/kagoj-logo.jpg"
              alt="Kagoj Primary App Icon"
              className="w-40 h-40 rounded-2xl border border-[#E5DFD3] shadow-xs object-cover"
            />
            <span className="text-[11px] font-semibold text-[#57534E]">
              Primary App Icon (1:1)
            </span>
          </div>
          <div className="md:col-span-8 p-4 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3] flex flex-col items-center justify-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/brand/kagoj-banner.svg"
              alt="Kagoj Brand Banner"
              className="w-full max-h-48 rounded-xl border border-[#E5DFD3] object-contain bg-[#FAF8F4]"
            />
            <span className="text-[11px] font-semibold text-[#57534E]">
              Editorial Brand Banner &amp; OG Card (SVG)
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {BRAND_COLORS.map((c) => (
            <div
              key={c.hex}
              className="p-3 rounded-xl border border-[#E5DFD3] flex items-center gap-3"
            >
              <span
                className="w-9 h-9 rounded-lg border border-black/10 shrink-0"
                style={{ backgroundColor: c.hex }}
              />
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#141A23] truncate">
                  {c.name}
                </p>
                <p className="text-[10px] font-mono text-[#78716C]">{c.hex}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Immutable Audit Log */}
      <div className="bg-white rounded-2xl border border-[#E5DFD3] p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-serif text-lg font-bold text-[#141A23] flex items-center gap-2">
              <Unlock className="w-4 h-4 text-[#0F766E]" />
              Security &amp; Encryption Audit Trail
            </h3>
            <p className="text-xs text-[#78716C]">
              Zero-content cryptographic event ledger for compliance and
              forensics.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAudit()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#E5DFD3] hover:bg-[#FAF8F4] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#E5DFD3] max-h-[320px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#FAF8F4] border-b border-[#E5DFD3]">
              <tr className="text-[#57534E]">
                <th className="px-4 py-2.5 font-bold">Time</th>
                <th className="px-4 py-2.5 font-bold">Action</th>
                <th className="px-4 py-2.5 font-bold">Actor</th>
                <th className="px-4 py-2.5 font-bold">Resource</th>
                <th className="px-4 py-2.5 font-bold">Encryption Proof</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5DFD3]">
              {logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-6 text-center text-[#78716C]"
                  >
                    No security events recorded yet. Upload a document or create
                    an API key to see live audit entries.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#FAF8F4]/60">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-[#78716C] whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleTimeString()}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-[#141A23]">
                      {log.action}
                    </td>
                    <td className="px-4 py-2.5 text-[#57534E]">{log.actor}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-[#57534E]">
                      {log.resourceId || log.resourceType}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-[#0F766E]">
                      {log.encryptionStatus}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

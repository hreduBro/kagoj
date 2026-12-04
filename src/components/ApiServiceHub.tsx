"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  KeyRound,
  Play,
  Plus,
  Terminal,
  Trash2,
} from "lucide-react";
import type { ApiKeyRecord } from "@/lib/types";

export function ApiServiceHub() {
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [newKeyName, setNewKeyName] = useState("");
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [lang, setLang] = useState<"curl" | "node" | "python" | "java">("curl");
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [origin, setOrigin] = useState("http://localhost:3000");

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
    }
  }, []);

  const loadKeys = useCallback(async () => {
    const res = await fetch("/api/v1/api-keys");
    if (res.ok) {
      const data = (await res.json()) as { apiKeys: ApiKeyRecord[] };
      setApiKeys(data.apiKeys);
    }
  }, []);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setCreating(true);
    try {
      const res = await fetch("/api/v1/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newKeyName.trim(),
          scopes: ["extract", "batch", "documents"],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          apiKey: ApiKeyRecord;
          rawKey: string;
        };
        setCreatedSecret(data.rawKey);
        setNewKeyName("");
        await loadKeys();
      }
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    await fetch(`/api/v1/api-keys/${id}`, { method: "DELETE" });
    await loadKeys();
  };

  const sampleKey = createdSecret || "kgj_live_YOUR_API_KEY";

  const snippets: Record<typeof lang, string> = {
    curl: `# Single Document Extraction (Prescription, Halkhata, Handwritten Note, PDF)
curl -X POST "${origin}/api/v1/extract" \\
  -H "Authorization: Bearer ${sampleKey}" \\
  -F "file=@prescription.jpg" \\
  -F "zeroRetention=false" \\
  -F "piiRedacted=false"

# Batch Extraction (up to 50 files concurrently)
curl -X POST "${origin}/api/v1/batches" \\
  -H "Authorization: Bearer ${sampleKey}" \\
  -F "name=Clinic Morning Batch" \\
  -F "files=@rx-01.jpg" \\
  -F "files=@halkhata-page18.pdf"`,

    node: `// Node.js / TypeScript Service Integration
const form = new FormData();
form.append("file", new Blob([fileBytes], { type: "image/jpeg" }), "halkhata.jpg");
form.append("piiRedacted", "true");
form.append("zeroRetention", "true");

const res = await fetch("${origin}/api/v1/extract", {
  method: "POST",
  headers: { Authorization: "Bearer ${sampleKey}" },
  body: form,
});
const { document } = await res.json();
console.log(document.extraction.fields, document.extraction.lineItems);`,

    python: `# Python Microservice Client
import requests

with open("doctor_prescription.pdf", "rb") as f:
    res = requests.post(
        "${origin}/api/v1/extract",
        headers={"Authorization": "Bearer ${sampleKey}"},
        files={"file": ("doctor_prescription.pdf", f, "application/pdf")},
        data={"zeroRetention": "true", "piiRedacted": "false"},
    )
data = res.json()["document"]["extraction"]
print(data["documentTypeLabel"], data["lineItems"])`,

    java: `// Java / Spring WebClient Integration
MultipartBodyBuilder builder = new MultipartBodyBuilder();
builder.part("file", new FileSystemResource("halkhata.png"));
builder.part("zeroRetention", "false");

String json = webClient.post()
    .uri("${origin}/api/v1/extract")
    .header("Authorization", "Bearer ${sampleKey}")
    .body(BodyInserters.fromMultipartData(builder.build()))
    .retrieve()
    .bodyToMono(String.class)
    .block();`,
  };

  const handleTestHealth = async () => {
    setTesting(true);
    try {
      const headers: Record<string, string> = {};
      if (createdSecret) {
        headers.Authorization = `Bearer ${createdSecret}`;
      }
      const res = await fetch("/api/v1/health", { headers });
      const data = await res.json();
      setTestOutput(JSON.stringify(data, null, 2));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Service Keys Section */}
      <div className="bg-white rounded-2xl border border-[#E5DFD3] p-6 shadow-xs space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl font-bold text-[#141A23] flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-[#0F766E]" />
              Service-to-Service API Keys
            </h2>
            <p className="text-xs text-[#57534E] mt-0.5">
              Integrate Kagoj into any ERP, hospital EHR, accounting software,
              or mobile app. Keys are hashed with SHA-256 and never stored in
              plaintext.
            </p>
          </div>
          <a
            href="/api/v1/openapi"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border border-[#E5DFD3] bg-[#FAF8F4] text-[#141A23] hover:border-[#0F766E] transition"
          >
            <Code2 className="w-3.5 h-3.5 text-[#0F766E]" />
            OpenAPI 3.1 Spec
            <ExternalLink className="w-3 h-3 text-[#78716C]" />
          </a>
        </div>

        <form onSubmit={handleCreateKey} className="flex flex-wrap gap-2.5">
          <input
            type="text"
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="Service name (e.g. Hospital EHR Prod, Accounting ERP)"
            className="flex-1 min-w-[240px] px-3.5 py-2.5 rounded-xl border border-[#E5DFD3] text-xs bg-white focus:outline-none focus:border-[#0F766E]"
          />
          <button
            type="submit"
            disabled={creating || !newKeyName.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-[#141A23] text-[#FAF8F4] hover:bg-[#0F766E] disabled:opacity-50 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Generate API Key
          </button>
        </form>

        {createdSecret && (
          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-emerald-900">
                New API Key Generated — Copy it now (shown only once)
              </span>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(createdSecret);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 1800);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer"
              >
                {copiedKey ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy Key
                  </>
                )}
              </button>
            </div>
            <code className="block p-2.5 rounded-lg bg-white border border-emerald-200 font-mono text-xs text-[#141A23] break-all">
              {createdSecret}
            </code>
          </div>
        )}

        {/* Existing Keys Table */}
        <div className="overflow-x-auto rounded-xl border border-[#E5DFD3]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-[#FAF8F4] border-b border-[#E5DFD3] text-[#57534E]">
                <th className="px-4 py-2.5 font-bold">Service Name</th>
                <th className="px-4 py-2.5 font-bold">Key Prefix</th>
                <th className="px-4 py-2.5 font-bold">Scopes</th>
                <th className="px-4 py-2.5 font-bold">Status</th>
                <th className="px-4 py-2.5 font-bold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5DFD3]">
              {apiKeys.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-6 text-center text-[#78716C]"
                  >
                    No API keys generated yet. Create one above to connect
                    external systems to Kagoj.
                  </td>
                </tr>
              ) : (
                apiKeys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-4 py-3 font-semibold text-[#141A23]">
                      {k.name}
                    </td>
                    <td className="px-4 py-3 font-mono text-[#57534E]">
                      {k.prefix}••••••••
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1 flex-wrap">
                        {k.scopes.map((s) => (
                          <span
                            key={s}
                            className="px-2 py-0.5 rounded bg-[#FAF8F4] border border-[#E5DFD3] text-[10px] font-mono"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {k.revokedAt ? (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-red-50 text-red-700">
                          Revoked
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                          Active
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!k.revokedAt && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(k.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#C2410C] hover:underline cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SDK & Integration Code Snippets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-[#141A23] text-[#FAF8F4] rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-teal-400" />
              <span className="text-xs font-bold uppercase tracking-wider text-teal-300">
                Service Integration Snippets
              </span>
            </div>
            <div className="flex items-center gap-1 bg-white/10 p-1 rounded-lg">
              {(["curl", "node", "python", "java"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setLang(tab)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold uppercase transition cursor-pointer ${
                    lang === tab
                      ? "bg-[#0F766E] text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          <pre className="p-4 rounded-xl bg-black/35 border border-white/10 font-mono text-xs text-slate-200 overflow-x-auto leading-relaxed">
            {snippets[lang]}
          </pre>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(snippets[lang]);
                setCopiedSnippet(true);
                setTimeout(() => setCopiedSnippet(false), 1800);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/20 text-white cursor-pointer"
            >
              {copiedSnippet ? (
                <>
                  <Check className="w-3.5 h-3.5 text-teal-300" />
                  Copied Snippet
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Code
                </>
              )}
            </button>
          </div>
        </div>

        {/* Live API Ping Tester */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-[#E5DFD3] p-5 shadow-xs flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <h3 className="font-serif text-lg font-bold text-[#141A23]">
              Live Service Endpoint Check
            </h3>
            <p className="text-xs text-[#57534E] leading-relaxed">
              Verify that the Kagoj REST API, AES-256-GCM vault, and active OCR
              extraction engine are live and reachable by external systems.
            </p>
            <div className="flex items-center gap-2">
              <span className="px-2 py-1 rounded bg-[#0F766E]/10 text-[#0F766E] font-mono text-[11px] font-bold">
                GET
              </span>
              <code className="text-xs font-mono text-[#141A23]">
                /api/v1/health
              </code>
              <button
                type="button"
                onClick={handleTestHealth}
                disabled={testing}
                className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-[#0F766E] text-white hover:bg-[#0D9488] cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                {testing ? "Testing..." : "Run Ping"}
              </button>
            </div>
          </div>

          <pre className="flex-1 min-h-[190px] max-h-[260px] overflow-auto p-3.5 rounded-xl bg-[#FAF8F4] border border-[#E5DFD3] font-mono text-[11px] text-[#141A23]">
            {testOutput || '// Click "Run Ping" to inspect live JSON response'}
          </pre>
        </div>
      </div>
    </div>
  );
}

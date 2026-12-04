import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({
    openapi: "3.1.0",
    info: {
      title: "Kagoj (কাগজ) Document Intelligence API",
      version: "1.0.0",
      description:
        "Zero-leak, AES-256-GCM encrypted multilingual handwriting, doctor prescription, halkhata ledger, and PDF extraction service.",
    },
    servers: [{ url: "/api/v1", description: "Kagoj Monolith Service API" }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Kagoj API Key (kgj_live_...)",
        },
        ApiKeyHeader: {
          type: "apiKey",
          in: "header",
          name: "x-api-key",
        },
      },
    },
    security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
    paths: {
      "/health": {
        get: {
          summary: "Service health, vault status, and active extraction engine",
          responses: { "200": { description: "Operational status" } },
        },
      },
      "/extract": {
        post: {
          summary: "Extract structured data from a single image or PDF",
          description:
            "Accepts multipart/form-data (file, zeroRetention, piiRedacted, documentTypeHint, languageHint) or application/json (base64Data, fileName, mimeType).",
          responses: {
            "201": { description: "Encrypted document & structured extraction" },
            "401": { description: "Invalid API key" },
          },
        },
      },
      "/batches": {
        get: {
          summary: "List batch extraction jobs",
          responses: { "200": { description: "Array of batch jobs" } },
        },
        post: {
          summary: "Create and run an async multi-file batch extraction job",
          description: "Accepts multipart/form-data with multiple 'files' entries.",
          responses: { "202": { description: "Batch queued and processing" } },
        },
      },
      "/batches/{id}": {
        get: {
          summary: "Get batch progress and per-document extracted results",
          responses: { "200": { description: "Batch record with documents" } },
        },
        post: {
          summary: "Retry failed documents in a batch",
          responses: { "200": { description: "Updated batch record" } },
        },
      },
      "/documents": {
        get: {
          summary: "List encrypted documents with optional search & category filter",
          responses: { "200": { description: "Document list" } },
        },
      },
      "/documents/{id}": {
        get: { summary: "Get decrypted structured data for a document" },
        patch: { summary: "Save human-verified edits to extracted fields" },
        delete: { summary: "Cryptographically shred and delete document" },
      },
      "/documents/{id}/file": {
        get: { summary: "Stream decrypted original document binary for preview" },
      },
    },
  });
}

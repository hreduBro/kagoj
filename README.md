# Kagoj (কাগজ) — Zero-Leak Document & Handwriting Intelligence

**Kagoj** is an end-to-end encrypted full-stack Next.js monolith and REST API service that extracts structured data from handwritten doctor prescriptions, Bengali *halkhata* (হালখাতা) accounting ledgers, multilingual handwritten notes, images, and PDFs.

## Key Capabilities

- **Multilingual Handwriting & Document OCR**: Auto-detects document category, language/script (Bangla, English, Hindi, Arabic, Urdu, etc.), key-value fields, structured tables/line items, and raw transcriptions via Gemini Vision (`@google/genai`), with a built-in realistic Demo Mode when `GEMINI_API_KEY` is not set.
- **Interactive Split-Pane Preview & Verification**: Zoom/rotate original images or view embedded PDFs alongside editable structured fields, line items, raw transcripts, JSON payloads, and CSV/JSON/E2EE exports.
- **Concurrent Batch Processing**: Upload up to 50 files per batch with live progress tracking, retry support, bulk export, and optional completion webhooks.
- **Zero-Leak AES-256-GCM Security**:
  - Per-document 256-bit DEK wrapped by a Master KEK (`AES-256-GCM` envelope encryption) for both binary files and extracted JSON in SQLite.
  - **Zero-Retention (Shred-After-Extract)** mode never persists raw files to disk; deleted files are cryptographically overwritten before unlinking.
  - **PII Redaction** toggle and **Client-Side Web Crypto AES-256-GCM** `.kagoj.enc.json` bundle exports.
  - Immutable zero-content Security Audit Trail.
- **Service-to-Service REST API (`/api/v1`)**: Scoped SHA-256-hashed API keys (`kgj_live_...`), OpenAPI 3.1 spec (`/api/v1/openapi`), and ready-to-copy cURL, Node.js, Python, and Java snippets.

## Quick Start

```bash
cp .env.example .env.local
# Optional: add GEMINI_API_KEY in .env.local for live multimodal handwriting extraction
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

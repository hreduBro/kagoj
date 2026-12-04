import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import crypto from "node:crypto";
import {
  decryptJson,
  encryptJson,
  ensureDataDirs,
  shredEncryptedBlob,
  type WrappedEnvelope,
} from "../security/vault";
import type {
  ApiKeyRecord,
  AuditLogRecord,
  BatchRecord,
  DocumentCategory,
  DocumentRecord,
  EncryptionMetadata,
  ExtractionResult,
  ExtractionStatus,
} from "../types";

let dbInstance: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const { dataDir } = ensureDataDirs();
  const dbPath = path.join(dataDir, "kagoj.db");
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      total_files INTEGER NOT NULL DEFAULT 0,
      completed_files INTEGER NOT NULL DEFAULT 0,
      failed_files INTEGER NOT NULL DEFAULT 0,
      zero_retention INTEGER NOT NULL DEFAULT 0,
      pii_redacted INTEGER NOT NULL DEFAULT 0,
      document_type_hint TEXT,
      language_hint TEXT,
      webhook_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      batch_id TEXT,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      document_type TEXT,
      detected_languages TEXT NOT NULL DEFAULT '[]',
      overall_confidence REAL,
      verified INTEGER NOT NULL DEFAULT 0,
      extraction_encrypted TEXT,
      blob_envelope TEXT,
      encryption_meta TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      scopes TEXT NOT NULL DEFAULT '["extract","batch","documents"]',
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      encryption_status TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_docs_batch ON documents(batch_id);
    CREATE INDEX IF NOT EXISTS idx_docs_created ON documents(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
  `);

  dbInstance = db;
  return db;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

interface RawDocRow {
  id: string;
  batch_id: string | null;
  file_name: string;
  mime_type: string;
  file_size: number;
  status: ExtractionStatus;
  error_message: string | null;
  document_type: DocumentCategory | null;
  detected_languages: string;
  overall_confidence: number | null;
  verified: number;
  extraction_encrypted: string | null;
  blob_envelope: string | null;
  encryption_meta: string;
  created_at: string;
  updated_at: string;
}

function hydrateDocument(row: RawDocRow): DocumentRecord {
  let extraction: ExtractionResult | null = null;
  if (row.extraction_encrypted) {
    try {
      extraction = decryptJson<ExtractionResult>(row.extraction_encrypted);
    } catch {
      extraction = null;
    }
  }
  return {
    id: row.id,
    batchId: row.batch_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    status: row.status,
    errorMessage: row.error_message,
    documentType: row.document_type,
    detectedLanguages: JSON.parse(row.detected_languages || "[]"),
    overallConfidence: row.overall_confidence,
    verified: Boolean(row.verified),
    extraction,
    encryption: JSON.parse(row.encryption_meta) as EncryptionMetadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createDocumentRecord(input: {
  id: string;
  batchId?: string | null;
  fileName: string;
  mimeType: string;
  fileSize: number;
  status: ExtractionStatus;
  blobEnvelope: WrappedEnvelope | null;
  encryption: EncryptionMetadata;
}): DocumentRecord {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO documents (
      id, batch_id, file_name, mime_type, file_size, status,
      blob_envelope, encryption_meta, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.batchId ?? null,
    input.fileName,
    input.mimeType,
    input.fileSize,
    input.status,
    input.blobEnvelope ? JSON.stringify(input.blobEnvelope) : null,
    JSON.stringify(input.encryption),
    now,
    now
  );
  return getDocumentById(input.id)!;
}

export function updateDocumentStatus(
  id: string,
  status: ExtractionStatus,
  errorMessage?: string | null
): void {
  const db = getDb();
  db.prepare(
    `UPDATE documents SET status = ?, error_message = ?, updated_at = ? WHERE id = ?`
  ).run(status, errorMessage ?? null, new Date().toISOString(), id);
}

export function saveDocumentExtraction(
  id: string,
  extraction: ExtractionResult,
  options?: { verified?: boolean; encryptionOverride?: EncryptionMetadata }
): DocumentRecord | null {
  const db = getDb();
  const sealedExtraction = encryptJson(extraction);
  const now = new Date().toISOString();

  if (options?.encryptionOverride) {
    db.prepare(
      `UPDATE documents
       SET status = 'completed',
           error_message = NULL,
           document_type = ?,
           detected_languages = ?,
           overall_confidence = ?,
           verified = COALESCE(?, verified),
           extraction_encrypted = ?,
           encryption_meta = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      extraction.documentType,
      JSON.stringify(extraction.detectedLanguages),
      extraction.overallConfidence,
      options.verified !== undefined ? (options.verified ? 1 : 0) : null,
      sealedExtraction,
      JSON.stringify(options.encryptionOverride),
      now,
      id
    );
  } else {
    db.prepare(
      `UPDATE documents
       SET status = 'completed',
           error_message = NULL,
           document_type = ?,
           detected_languages = ?,
           overall_confidence = ?,
           verified = COALESCE(?, verified),
           extraction_encrypted = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      extraction.documentType,
      JSON.stringify(extraction.detectedLanguages),
      extraction.overallConfidence,
      options?.verified !== undefined ? (options.verified ? 1 : 0) : null,
      sealedExtraction,
      now,
      id
    );
  }
  return getDocumentById(id);
}

export function getDocumentById(id: string): DocumentRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM documents WHERE id = ?`)
    .get(id) as RawDocRow | undefined;
  return row ? hydrateDocument(row) : null;
}

export function getDocumentBlobEnvelope(id: string): {
  envelope: WrappedEnvelope | null;
  mimeType: string;
  fileName: string;
  encryption: EncryptionMetadata;
} | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT blob_envelope, mime_type, file_name, encryption_meta FROM documents WHERE id = ?`
    )
    .get(id) as
    | {
        blob_envelope: string | null;
        mime_type: string;
        file_name: string;
        encryption_meta: string;
      }
    | undefined;
  if (!row) return null;
  return {
    envelope: row.blob_envelope
      ? (JSON.parse(row.blob_envelope) as WrappedEnvelope)
      : null,
    mimeType: row.mime_type,
    fileName: row.file_name,
    encryption: JSON.parse(row.encryption_meta) as EncryptionMetadata,
  };
}

export function listDocuments(options?: {
  limit?: number;
  batchId?: string;
  documentType?: string;
  search?: string;
}): DocumentRecord[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (options?.batchId) {
    clauses.push("batch_id = ?");
    params.push(options.batchId);
  }
  if (options?.documentType && options.documentType !== "all") {
    clauses.push("document_type = ?");
    params.push(options.documentType);
  }
  if (options?.search) {
    clauses.push("file_name LIKE ?");
    params.push(`%${options.search}%`);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(options?.limit ?? 100, 200);
  const rows = db
    .prepare(`SELECT * FROM documents ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...params, limit) as unknown as RawDocRow[];

  return rows.map(hydrateDocument);
}

export function deleteDocumentRecord(id: string): boolean {
  const db = getDb();
  shredEncryptedBlob(id);
  const result = db.prepare(`DELETE FROM documents WHERE id = ?`).run(id);
  return Number(result.changes) > 0;
}

// ============================================================================
// Batches
// ============================================================================

interface RawBatchRow {
  id: string;
  name: string;
  status: BatchRecord["status"];
  total_files: number;
  completed_files: number;
  failed_files: number;
  zero_retention: number;
  pii_redacted: number;
  document_type_hint: string | null;
  language_hint: string | null;
  webhook_url: string | null;
  created_at: string;
  updated_at: string;
}

function hydrateBatch(row: RawBatchRow): BatchRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    totalFiles: row.total_files,
    completedFiles: row.completed_files,
    failedFiles: row.failed_files,
    zeroRetention: Boolean(row.zero_retention),
    piiRedacted: Boolean(row.pii_redacted),
    documentTypeHint: row.document_type_hint,
    languageHint: row.language_hint,
    webhookUrl: row.webhook_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createBatchRecord(input: {
  id: string;
  name: string;
  totalFiles: number;
  zeroRetention: boolean;
  piiRedacted: boolean;
  documentTypeHint?: string | null;
  languageHint?: string | null;
  webhookUrl?: string | null;
}): BatchRecord {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO batches (
      id, name, status, total_files, completed_files, failed_files,
      zero_retention, pii_redacted, document_type_hint, language_hint, webhook_url,
      created_at, updated_at
    ) VALUES (?, ?, 'queued', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.id,
    input.name,
    input.totalFiles,
    input.zeroRetention ? 1 : 0,
    input.piiRedacted ? 1 : 0,
    input.documentTypeHint ?? null,
    input.languageHint ?? null,
    input.webhookUrl ?? null,
    now,
    now
  );
  return getBatchById(input.id)!;
}

export function recomputeBatchProgress(batchId: string): BatchRecord | null {
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN status IN ('queued','encrypting','extracting') THEN 1 ELSE 0 END) as pending
       FROM documents WHERE batch_id = ?`
    )
    .get(batchId) as {
    total: number;
    completed: number;
    failed: number;
    pending: number;
  };

  let status: BatchRecord["status"] = "processing";
  if (counts.pending === 0) {
    if (counts.failed === 0) status = "completed";
    else if (counts.completed === 0) status = "failed";
    else status = "completed_with_errors";
  }

  db.prepare(
    `UPDATE batches
     SET total_files = ?, completed_files = ?, failed_files = ?, status = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    counts.total,
    counts.completed || 0,
    counts.failed || 0,
    status,
    new Date().toISOString(),
    batchId
  );
  return getBatchById(batchId);
}

export function getBatchById(
  id: string,
  includeDocuments = false
): BatchRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM batches WHERE id = ?`)
    .get(id) as RawBatchRow | undefined;
  if (!row) return null;
  const batch = hydrateBatch(row);
  if (includeDocuments) {
    batch.documents = listDocuments({ batchId: id, limit: 200 });
  }
  return batch;
}

export function listBatches(limit = 50): BatchRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM batches ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as unknown as RawBatchRow[];
  return rows.map(hydrateBatch);
}

// ============================================================================
// API Keys
// ============================================================================

interface RawApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  key_hash: string;
  scopes: string;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export function createApiKeyRecord(input: {
  name: string;
  prefix: string;
  keyHash: string;
  scopes: string[];
}): ApiKeyRecord {
  const db = getDb();
  const id = newId("key");
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO api_keys (id, name, prefix, key_hash, scopes, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, input.name, input.prefix, input.keyHash, JSON.stringify(input.scopes), now);

  return {
    id,
    name: input.name,
    prefix: input.prefix,
    scopes: input.scopes,
    lastUsedAt: null,
    createdAt: now,
    revokedAt: null,
  };
}

export function listApiKeys(): ApiKeyRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM api_keys ORDER BY created_at DESC`)
    .all() as unknown as RawApiKeyRow[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scopes: JSON.parse(r.scopes || "[]"),
    lastUsedAt: r.last_used_at,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
  }));
}

export function verifyApiKeyHash(keyHash: string): ApiKeyRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`)
    .get(keyHash) as RawApiKeyRow | undefined;
  if (!row) return null;
  const now = new Date().toISOString();
  db.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`).run(now, row.id);
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: JSON.parse(row.scopes || "[]"),
    lastUsedAt: now,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

export function revokeApiKey(id: string): boolean {
  const db = getDb();
  const result = db
    .prepare(`UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
    .run(new Date().toISOString(), id);
  return Number(result.changes) > 0;
}

// ============================================================================
// Audit Logs
// ============================================================================

export function recordAuditLog(input: {
  action: string;
  actor: string;
  resourceType: AuditLogRecord["resourceType"];
  resourceId?: string | null;
  encryptionStatus: string;
  metadata?: Record<string, unknown>;
}): AuditLogRecord {
  const db = getDb();
  const id = newId("aud");
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_logs (
      id, action, actor, resource_type, resource_id, encryption_status, metadata, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.action,
    input.actor,
    input.resourceType,
    input.resourceId ?? null,
    input.encryptionStatus,
    JSON.stringify(input.metadata ?? {}),
    createdAt
  );
  return {
    id,
    action: input.action,
    actor: input.actor,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    encryptionStatus: input.encryptionStatus,
    metadata: input.metadata ?? {},
    createdAt,
  };
}

export function listAuditLogs(limit = 60): AuditLogRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as unknown as Array<{
    id: string;
    action: string;
    actor: string;
    resource_type: AuditLogRecord["resourceType"];
    resource_id: string | null;
    encryption_status: string;
    metadata: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    actor: r.actor,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    encryptionStatus: r.encryption_status,
    metadata: JSON.parse(r.metadata || "{}"),
    createdAt: r.created_at,
  }));
}

export function getDashboardMetrics() {
  const db = getDb();
  const docStats = db
    .prepare(
      `SELECT
        COUNT(*) as totalDocs,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completedDocs,
        SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END) as verifiedDocs,
        AVG(overall_confidence) as avgConfidence
       FROM documents`
    )
    .get() as {
    totalDocs: number;
    completedDocs: number;
    verifiedDocs: number;
    avgConfidence: number | null;
  };
  const batchStats = db
    .prepare(`SELECT COUNT(*) as totalBatches FROM batches`)
    .get() as { totalBatches: number };
  const keyStats = db
    .prepare(`SELECT COUNT(*) as activeKeys FROM api_keys WHERE revoked_at IS NULL`)
    .get() as { activeKeys: number };

  return {
    totalDocuments: docStats.totalDocs || 0,
    completedDocuments: docStats.completedDocs || 0,
    verifiedDocuments: docStats.verifiedDocs || 0,
    avgConfidence: docStats.avgConfidence
      ? Math.round(docStats.avgConfidence * 100) / 100
      : 0,
    totalBatches: batchStats.totalBatches || 0,
    activeApiKeys: keyStats.activeKeys || 0,
  };
}

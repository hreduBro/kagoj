export type DocumentCategory =
  | "prescription"
  | "halkhata"
  | "handwritten_note"
  | "invoice_receipt"
  | "identity_form"
  | "general_document";

export type ExtractionStatus =
  | "queued"
  | "encrypting"
  | "extracting"
  | "completed"
  | "failed";

export interface ExtractedField {
  key: string;
  label: string;
  value: string;
  confidence: number; // 0 to 1
  category?: string;
  pii?: boolean;
}

export interface ExtractedLineItem {
  id: string;
  columns: Record<string, string>;
  confidence: number;
}

export interface ExtractionResult {
  documentType: DocumentCategory;
  documentTypeLabel: string;
  title: string;
  detectedLanguages: string[];
  isHandwritten: boolean;
  overallConfidence: number;
  summary: string;
  fields: ExtractedField[];
  lineItemsHeader: string[];
  lineItems: ExtractedLineItem[];
  rawTranscript: string;
  translatedSummary?: string;
  warnings: string[];
  provider: "gemini" | "demo";
  model: string;
  processingMs: number;
}

export interface EncryptionMetadata {
  algorithm: "AES-256-GCM";
  keyWrapping: "KEK-AES-256-GCM-ENVELOPE";
  keyFingerprint: string;
  contentSha256: string;
  encryptedAt: string;
  zeroRetention: boolean;
  fileShredded: boolean;
  piiRedacted: boolean;
  clientSideEncrypted: boolean;
}

export interface DocumentRecord {
  id: string;
  batchId: string | null;
  fileName: string;
  mimeType: string;
  fileSize: number;
  status: ExtractionStatus;
  errorMessage: string | null;
  documentType: DocumentCategory | null;
  detectedLanguages: string[];
  overallConfidence: number | null;
  verified: boolean;
  extraction: ExtractionResult | null;
  encryption: EncryptionMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface BatchRecord {
  id: string;
  name: string;
  status: "queued" | "processing" | "completed" | "completed_with_errors" | "failed";
  totalFiles: number;
  completedFiles: number;
  failedFiles: number;
  zeroRetention: boolean;
  piiRedacted: boolean;
  documentTypeHint: string | null;
  languageHint: string | null;
  webhookUrl: string | null;
  createdAt: string;
  updatedAt: string;
  documents?: DocumentRecord[];
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface AuditLogRecord {
  id: string;
  action: string;
  actor: string;
  resourceType: "document" | "batch" | "api_key" | "vault" | "system";
  resourceId: string | null;
  encryptionStatus: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

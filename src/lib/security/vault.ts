import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtractionResult } from "../types";

export interface WrappedEnvelope {
  v: 1;
  alg: "AES-256-GCM";
  iv: string;
  authTag: string;
  wrappedDek: string;
  dekIv: string;
  dekAuthTag: string;
  keyFingerprint: string;
}

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.VERCEL ||
    process.cwd().startsWith("/var/task")
);

function resolveInitialDataDir(): string {
  if (process.env.KAGOJ_DATA_DIR?.trim()) {
    return path.resolve(
      /*turbopackIgnore: true*/ process.cwd(),
      process.env.KAGOJ_DATA_DIR.trim()
    );
  }
  if (IS_SERVERLESS) {
    return path.join(os.tmpdir(), "kagoj-data");
  }
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), ".kagoj-data");
}

let activeDataDir: string | null = null;
let cachedMasterKey: Buffer | null = null;
let cachedFingerprint: string | null = null;

export function ensureDataDirs(): { dataDir: string; blobsDir: string } {
  if (!activeDataDir) {
    const preferred = resolveInitialDataDir();
    try {
      if (!fs.existsSync(preferred)) {
        fs.mkdirSync(preferred, { recursive: true, mode: 0o700 });
      }
      activeDataDir = preferred;
    } catch {
      const fallback = path.join(os.tmpdir(), "kagoj-data");
      if (!fs.existsSync(fallback)) {
        fs.mkdirSync(fallback, { recursive: true, mode: 0o700 });
      }
      activeDataDir = fallback;
    }
  }

  const blobsDir = path.join(activeDataDir, "blobs");
  if (!fs.existsSync(blobsDir)) {
    fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
  }
  return { dataDir: activeDataDir, blobsDir };
}

function getMasterKey(): { key: Buffer; fingerprint: string } {
  if (cachedMasterKey && cachedFingerprint) {
    return { key: cachedMasterKey, fingerprint: cachedFingerprint };
  }

  const { dataDir } = ensureDataDirs();
  const masterKeyFile = path.join(dataDir, ".master.key");

  const envKey = process.env.KAGOJ_MASTER_KEY?.trim();
  const netlifySiteSeed =
    process.env.SITE_ID || process.env.NETLIFY_SITE_ID || process.env.URL;
  let key: Buffer;

  if (envKey && envKey.length >= 16) {
    key = crypto.scryptSync(envKey, "kagoj-kek-salt-v1", 32);
  } else if (IS_SERVERLESS && netlifySiteSeed) {
    // Deterministic site-scoped KEK across serverless containers until KAGOJ_MASTER_KEY is set
    key = crypto.scryptSync(
      `${netlifySiteSeed}:kagoj-serverless-kek-v1`,
      "kagoj-kek-salt-v1",
      32
    );
  } else if (fs.existsSync(masterKeyFile)) {
    const hex = fs.readFileSync(masterKeyFile, "utf8").trim();
    key = Buffer.from(hex, "hex");
    if (key.length !== 32) {
      key = crypto.scryptSync(hex, "kagoj-kek-salt-v1", 32);
    }
  } else {
    key = crypto.randomBytes(32);
    fs.writeFileSync(masterKeyFile, key.toString("hex"), {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  const fingerprint = crypto
    .createHash("sha256")
    .update(key)
    .digest("hex")
    .slice(0, 16)
    .toUpperCase();

  cachedMasterKey = key;
  cachedFingerprint = fingerprint;
  return { key, fingerprint };
}

export function getVaultStatus() {
  const { fingerprint } = getMasterKey();
  const { dataDir } = ensureDataDirs();
  return {
    algorithm: "AES-256-GCM" as const,
    keyWrapping: "KEK-AES-256-GCM-ENVELOPE" as const,
    keyFingerprint: fingerprint,
    keySource: process.env.KAGOJ_MASTER_KEY ? "environment" : "local_sealed_key",
    dataDir: path.basename(dataDir),
  };
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * Envelope-encrypts any buffer using a fresh per-object 256-bit DEK
 * wrapped by the Master KEK (AES-256-GCM).
 */
export function encryptBuffer(plaintext: Buffer): {
  ciphertext: Buffer;
  envelope: WrappedEnvelope;
  contentSha256: string;
} {
  const { key: kek, fingerprint } = getMasterKey();
  const contentSha256 = sha256Hex(plaintext);

  // 1. Generate unique 256-bit DEK and 96-bit IV for payload
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", dek, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // 2. Wrap DEK using KEK
  const dekIv = crypto.randomBytes(12);
  const wrapCipher = crypto.createCipheriv("aes-256-gcm", kek, dekIv);
  const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
  const dekAuthTag = wrapCipher.getAuthTag();

  // 3. Zero out DEK from memory
  dek.fill(0);

  return {
    ciphertext,
    contentSha256,
    envelope: {
      v: 1,
      alg: "AES-256-GCM",
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
      wrappedDek: wrappedDek.toString("base64"),
      dekIv: dekIv.toString("base64"),
      dekAuthTag: dekAuthTag.toString("base64"),
      keyFingerprint: fingerprint,
    },
  };
}

export function decryptBuffer(
  ciphertext: Buffer,
  envelope: WrappedEnvelope
): Buffer {
  const { key: kek } = getMasterKey();

  // 1. Unwrap DEK
  const unwrapDecipher = crypto.createDecipheriv(
    "aes-256-gcm",
    kek,
    Buffer.from(envelope.dekIv, "base64")
  );
  unwrapDecipher.setAuthTag(Buffer.from(envelope.dekAuthTag, "base64"));
  const dek = Buffer.concat([
    unwrapDecipher.update(Buffer.from(envelope.wrappedDek, "base64")),
    unwrapDecipher.final(),
  ]);

  try {
    // 2. Decrypt payload
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      dek,
      Buffer.from(envelope.iv, "base64")
    );
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    dek.fill(0);
  }
}

export function encryptJson(value: unknown): string {
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const { ciphertext, envelope } = encryptBuffer(plaintext);
  return JSON.stringify({
    envelope,
    data: ciphertext.toString("base64"),
  });
}

export function decryptJson<T>(sealed: string): T {
  const parsed = JSON.parse(sealed) as {
    envelope: WrappedEnvelope;
    data: string;
  };
  const plain = decryptBuffer(Buffer.from(parsed.data, "base64"), parsed.envelope);
  return JSON.parse(plain.toString("utf8")) as T;
}

export function writeEncryptedBlob(docId: string, plaintext: Buffer): {
  ciphertext: Buffer;
  envelope: WrappedEnvelope;
  contentSha256: string;
  blobPath: string;
} {
  const { blobsDir } = ensureDataDirs();
  const { ciphertext, envelope, contentSha256 } = encryptBuffer(plaintext);
  const blobPath = path.join(blobsDir, `${docId}.enc`);
  fs.writeFileSync(blobPath, ciphertext, { mode: 0o600 });
  return { ciphertext, envelope, contentSha256, blobPath };
}

export function readEncryptedBlob(
  docId: string,
  envelope: WrappedEnvelope
): Buffer | null {
  const { blobsDir } = ensureDataDirs();
  const blobPath = path.join(blobsDir, `${docId}.enc`);
  if (!fs.existsSync(blobPath)) return null;
  const ciphertext = fs.readFileSync(blobPath);
  return decryptBuffer(ciphertext, envelope);
}

/**
 * Cryptographically shreds a blob on disk (random overwrite + unlink)
 * to prevent forensic recovery.
 */
export function shredEncryptedBlob(docId: string): boolean {
  const { blobsDir } = ensureDataDirs();
  const blobPath = path.join(blobsDir, `${docId}.enc`);
  if (!fs.existsSync(blobPath)) return false;
  try {
    const stats = fs.statSync(blobPath);
    if (stats.size > 0) {
      const fd = fs.openSync(blobPath, "r+");
      try {
        fs.writeSync(fd, crypto.randomBytes(stats.size), 0, stats.size, 0);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
    fs.unlinkSync(blobPath);
    return true;
  } catch {
    try {
      fs.unlinkSync(blobPath);
    } catch {
      // ignore
    }
    return false;
  }
}

export function generateApiKey(): {
  rawKey: string;
  prefix: string;
  hash: string;
} {
  const secret = crypto.randomBytes(24).toString("base64url");
  const rawKey = `kgj_live_${secret}`;
  const prefix = rawKey.slice(0, 16);
  const hash = sha256Hex(rawKey);
  return { rawKey, prefix, hash };
}

export function hashApiKey(rawKey: string): string {
  return sha256Hex(rawKey.trim());
}

function maskSensitiveText(text: string): string {
  return text
    .replace(/(\+?\d[\d\s\-]{7,}\d)/g, "[REDACTED-PHONE]")
    .replace(
      /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
      "[REDACTED-EMAIL]"
    )
    .replace(/\b\d{10,17}\b/g, "[REDACTED-ID]");
}

export function applyPiiRedaction(result: ExtractionResult): ExtractionResult {
  return {
    ...result,
    summary: maskSensitiveText(result.summary),
    rawTranscript: maskSensitiveText(result.rawTranscript),
    translatedSummary: result.translatedSummary
      ? maskSensitiveText(result.translatedSummary)
      : undefined,
    fields: result.fields.map((field) => {
      const isPiiKey =
        field.pii ||
        /patient|phone|mobile|email|nid|ssn|address|contact|dob/i.test(
          `${field.key} ${field.label}`
        );
      return {
        ...field,
        pii: isPiiKey,
        value: isPiiKey ? "[REDACTED-PII]" : maskSensitiveText(field.value),
      };
    }),
    lineItems: result.lineItems.map((item) => ({
      ...item,
      columns: Object.fromEntries(
        Object.entries(item.columns).map(([k, v]) => [k, maskSensitiveText(v)])
      ),
    })),
  };
}

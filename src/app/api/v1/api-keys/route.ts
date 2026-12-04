import { NextRequest, NextResponse } from "next/server";
import {
  createApiKeyRecord,
  listApiKeys,
  recordAuditLog,
} from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import { generateApiKey } from "@/lib/security/vault";

export async function GET(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  return NextResponse.json({ apiKeys: listApiKeys() });
}

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    scopes?: string[];
  };
  const name = body.name?.trim();
  if (!name) {
    return NextResponse.json(
      { error: "API key name is required." },
      { status: 400 }
    );
  }

  const scopes =
    Array.isArray(body.scopes) && body.scopes.length > 0
      ? body.scopes
      : ["extract", "batch", "documents"];

  const { rawKey, prefix, hash } = generateApiKey();
  const apiKey = createApiKeyRecord({ name, prefix, keyHash: hash, scopes });

  recordAuditLog({
    action: "api_key.created",
    actor: auth.actor,
    resourceType: "api_key",
    resourceId: apiKey.id,
    encryptionStatus: "SHA-256_HASH_STORED_ONLY",
    metadata: { name, prefix, scopes },
  });

  // rawKey is returned ONCE upon creation and never stored in plaintext
  return NextResponse.json({ apiKey, rawKey }, { status: 201 });
}

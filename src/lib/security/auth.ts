import { NextRequest } from "next/server";
import { hashApiKey } from "./vault";
import { verifyApiKeyHash } from "../db/store";

export interface AuthContext {
  authorized: boolean;
  actor: string;
  viaApiKey: boolean;
  apiKeyName?: string;
  error?: string;
}

/**
 * Authenticates both first-party Kagoj Web UI requests and external
 * service-to-service API requests carrying `Authorization: Bearer kgj_live_...`
 * or `x-api-key: kgj_live_...`.
 */
export function authenticateRequest(request: NextRequest): AuthContext {
  const authHeader = request.headers.get("authorization");
  const apiKeyHeader = request.headers.get("x-api-key");

  let rawKey: string | null = null;
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    rawKey = authHeader.slice(7).trim();
  } else if (apiKeyHeader) {
    rawKey = apiKeyHeader.trim();
  }

  if (rawKey) {
    const keyHash = hashApiKey(rawKey);
    const keyRecord = verifyApiKeyHash(keyHash);
    if (!keyRecord) {
      return {
        authorized: false,
        actor: "anonymous",
        viaApiKey: true,
        error: "Invalid or revoked Kagoj API key.",
      };
    }
    return {
      authorized: true,
      actor: `api_key:${keyRecord.name}`,
      viaApiKey: true,
      apiKeyName: keyRecord.name,
    };
  }

  return {
    authorized: true,
    actor: "workspace_ui",
    viaApiKey: false,
  };
}

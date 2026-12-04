import { NextRequest, NextResponse } from "next/server";
import { recordAuditLog, revokeApiKey } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  const revoked = revokeApiKey(id);
  if (!revoked) {
    return NextResponse.json(
      { error: "API key not found or already revoked." },
      { status: 404 }
    );
  }

  recordAuditLog({
    action: "api_key.revoked",
    actor: auth.actor,
    resourceType: "api_key",
    resourceId: id,
    encryptionStatus: "REVOKED",
    metadata: {},
  });

  return NextResponse.json({ revoked: true, id });
}

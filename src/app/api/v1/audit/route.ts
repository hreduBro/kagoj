import { NextRequest, NextResponse } from "next/server";
import { listAuditLogs } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import {
  isNetlifyBlobsAvailable,
  listAuditLogsFromBlobs,
} from "@/lib/security/netlify-blobs";

export async function GET(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const limit = Math.min(Number(searchParams.get("limit") || 60), 200);
  const logs = isNetlifyBlobsAvailable()
    ? await listAuditLogsFromBlobs(limit)
    : listAuditLogs(limit);

  return NextResponse.json({ logs });
}

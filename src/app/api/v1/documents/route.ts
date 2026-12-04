import { NextRequest, NextResponse } from "next/server";
import { listDocuments } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";

export async function GET(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const documents = listDocuments({
    limit: Number(searchParams.get("limit") || 100),
    batchId: searchParams.get("batchId") || undefined,
    documentType: searchParams.get("documentType") || undefined,
    search: searchParams.get("search") || undefined,
  });

  return NextResponse.json({ documents, count: documents.length });
}

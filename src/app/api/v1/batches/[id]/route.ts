import { NextRequest, NextResponse } from "next/server";
import { retryFailedBatchItems } from "@/lib/batch/processor";
import { getBatchById } from "@/lib/db/store";
import { authenticateRequest } from "@/lib/security/auth";
import {
  getBatchFromBlobs,
  isNetlifyBlobsAvailable,
} from "@/lib/security/netlify-blobs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  let batch = isNetlifyBlobsAvailable()
    ? await getBatchFromBlobs(id, true)
    : getBatchById(id, true);
  if (!batch) {
    batch = getBatchById(id, true);
  }
  if (!batch) {
    return NextResponse.json({ error: "Batch not found." }, { status: 404 });
  }

  return NextResponse.json({ batch });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const { id } = await context.params;
  const batch = await retryFailedBatchItems(id, auth.actor);
  if (!batch) {
    return NextResponse.json({ error: "Batch not found." }, { status: 404 });
  }

  return NextResponse.json({ batch });
}

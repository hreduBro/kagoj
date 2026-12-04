import { NextResponse } from "next/server";
import { getDashboardMetrics } from "@/lib/db/store";
import { getActiveExtractionProvider } from "@/lib/extraction/engine";
import {
  getDashboardMetricsFromBlobs,
  isNetlifyBlobsAvailable,
} from "@/lib/security/netlify-blobs";
import { getVaultStatus } from "@/lib/security/vault";

export async function GET() {
  const metrics = isNetlifyBlobsAvailable()
    ? await getDashboardMetricsFromBlobs()
    : getDashboardMetrics();

  return NextResponse.json({
    service: "Kagoj (কাগজ) Document Intelligence Monolith",
    version: "1.0.0",
    status: "operational",
    timestamp: new Date().toISOString(),
    vault: getVaultStatus(),
    extraction: getActiveExtractionProvider(),
    metrics,
  });
}

import { NextRequest, NextResponse } from "next/server";
import { validateUploadFile } from "@/lib/batch/processor";
import { extractDocumentData } from "@/lib/extraction/engine";
import { authenticateRequest } from "@/lib/security/auth";

export async function POST(request: NextRequest) {
  const auth = authenticateRequest(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: 'Missing "file" field for page extraction.' },
        { status: 400 }
      );
    }

    const mimeType = file.type || "image/jpeg";
    const fileName = file.name || "page.jpg";
    const buffer = Buffer.from(await file.arrayBuffer());

    const validationError = validateUploadFile(mimeType, buffer.length);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const pageNumber = Number(formData.get("pageNumber") || 1);
    const totalPages = Number(formData.get("totalPages") || 1);
    const documentTypeHint = formData.get("documentTypeHint")?.toString() || null;
    const languageHint = formData.get("languageHint")?.toString() || null;

    const extraction = await extractDocumentData({
      buffer,
      mimeType,
      fileName:
        totalPages > 1
          ? `${fileName} (Page ${pageNumber} of ${totalPages})`
          : fileName,
      documentTypeHint,
      languageHint,
    });

    return NextResponse.json(
      { extraction, pageNumber, totalPages },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to extract page.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

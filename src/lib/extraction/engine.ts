import { GoogleGenAI } from "@google/genai";
import type {
  DocumentCategory,
  ExtractedField,
  ExtractedLineItem,
  ExtractionResult,
} from "../types";

export interface ExtractionInput {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  documentTypeHint?: string | null;
  languageHint?: string | null;
  forceDemo?: boolean;
  onChunk?: (charsReceived: number) => void;
}

export function getActiveExtractionProvider(): {
  provider: "gemini" | "demo";
  model: string;
  configured: boolean;
} {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash";
  if (apiKey && apiKey.length > 10) {
    return { provider: "gemini", model, configured: true };
  }
  return {
    provider: "demo",
    model: "kagoj-multilingual-demo-v1",
    configured: false,
  };
}

const EXTRACTION_SYSTEM_PROMPT = `You are Kagoj (কাগজ), an enterprise-grade multilingual document & handwriting extraction engine.
You accurately read ANY document image or PDF — including messy doctor prescriptions, traditional Bengali Halkhata (হালখাতা) accounting ledgers, handwritten notes in any language (Bangla, English, Hindi, Arabic, Urdu, Spanish, French, etc.), invoices, receipts, and forms.

Return ONLY valid JSON matching this exact TypeScript structure (no markdown fences):
{
  "documentType": "prescription" | "halkhata" | "handwritten_note" | "invoice_receipt" | "identity_form" | "general_document",
  "documentTypeLabel": "Human-friendly label, e.g., Doctor Prescription (Rx) or Bengali Halkhata Ledger",
  "title": "Short descriptive document title",
  "detectedLanguages": ["Bangla", "English"],
  "isHandwritten": true,
  "overallConfidence": 0.94,
  "summary": "Concise 1-2 sentence executive summary in English",
  "translatedSummary": "Optional English translation if primary text is non-English",
  "fields": [
    { "key": "snake_case_key", "label": "Display Label", "value": "Extracted value", "confidence": 0.96, "category": "Header | Patient | Ledger | Totals | Metadata", "pii": false }
  ],
  "lineItemsHeader": ["Column 1", "Column 2", "Column 3", "Column 4"],
  "lineItems": [
    { "id": "row-1", "columns": { "Column 1": "val", "Column 2": "val" }, "confidence": 0.93 }
  ],
  "rawTranscript": "Complete line-by-line transcription preserving original script (e.g. Bangla/Arabic/Hindi) and English",
  "warnings": ["Any illegible handwriting warnings or medical/financial verification notes"]
}

Rules:
- For Doctor Prescriptions: extract Doctor Name, Clinic/Hospital, BMDC/Reg No, Patient Name (pii:true), Age/Sex, Date, Vitals/Diagnosis, Advice, Follow-up in fields; extract every Medication as a lineItem with columns ["Medicine", "Dosage", "Schedule", "Duration"].
- For Halkhata / Ledgers / Stock Registers: extract Business/Register Name, Book/Page No, Totals in fields; extract every row across ALL pages as a lineItem.
- For Multi-Page PDFs: read and extract EVERY page completely (do not stop after Page 1). Include a "Page" column in lineItemsHeader/lineItems when rows span multiple pages, and separate pages with "--- Page N ---" in rawTranscript.
- Preserve exact original script (Bangla, Hindi, Arabic, etc.) alongside helpful English transliteration/translation where useful.
- Mark personal identifiers (patient name, phone, email, NID, address) with "pii": true.`;

async function runGeminiExtraction(
  input: ExtractionInput
): Promise<ExtractionResult> {
  const start = Date.now();
  const configuredModel = process.env.GEMINI_MODEL?.trim();
  const candidateModels = configuredModel
    ? [configuredModel]
    : ["gemini-3.8-flash", "gemini-flash-latest", "gemini-3-flash-preview"];
  // Instantiate with no explicit apiKey so @google/genai automatically uses
  // GEMINI_API_KEY and GOOGLE_GEMINI_BASE_URL (supports both direct Gemini API and Netlify AI Gateway)
  const ai = new GoogleGenAI({});

  const hintLines: string[] = [];
  if (input.documentTypeHint && input.documentTypeHint !== "auto") {
    hintLines.push(`Document Type Hint: ${input.documentTypeHint}`);
  }
  if (input.languageHint && input.languageHint !== "auto") {
    hintLines.push(`Language Hint: ${input.languageHint}`);
  }

  const userPrompt = [
    `Analyze and extract all structured data from file "${input.fileName}".`,
    ...hintLines,
    "Return strictly valid JSON.",
  ].join("\n");

  const isSvg =
    input.mimeType === "image/svg+xml" ||
    input.fileName.toLowerCase().endsWith(".svg");

  const parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = isSvg
    ? [
        { text: userPrompt },
        {
          text: `SVG Document Markup:\n${input.buffer.toString("utf8")}`,
        },
      ]
    : [
        { text: userPrompt },
        {
          inlineData: {
            mimeType: input.mimeType || "image/png",
            data: input.buffer.toString("base64"),
          },
        },
      ];

  let fullText = "";
  let usedModel = candidateModels[0];
  let lastError: unknown = null;
  let succeeded = false;

  for (const candidate of candidateModels) {
    try {
      usedModel = candidate;
      fullText = "";

      const baseConfig = {
        systemInstruction: EXTRACTION_SYSTEM_PROMPT,
        responseMimeType: "application/json",
        temperature: 0.1,
        maxOutputTokens: 16384,
      };

      const callStream = async (withThinkingBudgetZero: boolean) => {
        const stream = await ai.models.generateContentStream({
          model: candidate,
          contents: [{ role: "user", parts }],
          config: withThinkingBudgetZero
            ? { ...baseConfig, thinkingConfig: { thinkingBudget: 0 } }
            : baseConfig,
        });
        let acc = "";
        for await (const chunk of stream) {
          const piece = chunk.text || "";
          if (piece) {
            acc += piece;
            input.onChunk?.(acc.length);
          }
        }
        return acc;
      };

      try {
        fullText = await callStream(true);
      } catch (thinkingErr) {
        // Fallback without thinkingConfig if a specific model rejects thinkingBudget
        const msg = thinkingErr instanceof Error ? thinkingErr.message : "";
        if (/thinking/i.test(msg)) {
          fullText = await callStream(false);
        } else {
          throw thinkingErr;
        }
      }

      succeeded = true;
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!succeeded) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Gemini extraction failed across candidate models.");
  }

  const model = usedModel;

  const text = fullText.trim() || "{}";
  const cleaned = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "");
  const parsed = JSON.parse(cleaned) as Partial<ExtractionResult>;

  return {
    documentType: (parsed.documentType as DocumentCategory) || "general_document",
    documentTypeLabel: parsed.documentTypeLabel || "Structured Document",
    title: parsed.title || input.fileName,
    detectedLanguages:
      Array.isArray(parsed.detectedLanguages) && parsed.detectedLanguages.length > 0
        ? parsed.detectedLanguages
        : ["English"],
    isHandwritten: Boolean(parsed.isHandwritten),
    overallConfidence:
      typeof parsed.overallConfidence === "number"
        ? Math.max(0, Math.min(1, parsed.overallConfidence))
        : 0.91,
    summary: parsed.summary || "Document extracted successfully via Gemini Vision.",
    translatedSummary: parsed.translatedSummary,
    fields: Array.isArray(parsed.fields)
      ? (parsed.fields as ExtractedField[])
      : [],
    lineItemsHeader: Array.isArray(parsed.lineItemsHeader)
      ? parsed.lineItemsHeader
      : [],
    lineItems: Array.isArray(parsed.lineItems)
      ? (parsed.lineItems as ExtractedLineItem[]).map((item, idx) => ({
          id: item.id || `row-${idx + 1}`,
          columns: item.columns || {},
          confidence:
            typeof item.confidence === "number" ? item.confidence : 0.9,
        }))
      : [],
    rawTranscript: parsed.rawTranscript || "",
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    provider: "gemini",
    model,
    processingMs: Date.now() - start,
  };
}

function runDemoExtraction(input: ExtractionInput): Promise<ExtractionResult> {
  const start = Date.now();
  const lower = `${input.fileName} ${input.documentTypeHint || ""}`.toLowerCase();

  return new Promise((resolve) => {
    setTimeout(() => {
      if (
        lower.includes("prescription") ||
        lower.includes("rx") ||
        lower.includes("doctor") ||
        lower.includes("med")
      ) {
        resolve({
          documentType: "prescription",
          documentTypeLabel: "Doctor Prescription (Rx)",
          title: "Medical Prescription — Dr. Mahmudul Hasan",
          detectedLanguages: ["English", "Bangla (বাংলা)"],
          isHandwritten: true,
          overallConfidence: 0.96,
          summary:
            "Outpatient prescription for Acute URTI & Hypertension with 5 prescribed medications, clinical vitals, lab investigations, and 7-day follow-up advice.",
          translatedSummary:
            "Patient presents with 3 days of fever and dry cough; advised warm water, smoking cessation, and CBC follow-up in 7 days.",
          fields: [
            {
              key: "doctor_name",
              label: "Prescribing Physician",
              value: "Dr. Mahmudul Hasan, MBBS, FCPS (Medicine)",
              confidence: 0.99,
              category: "Header",
            },
            {
              key: "clinic_name",
              label: "Clinic / Hospital",
              value: "Square Medical Center, Dhaka",
              confidence: 0.98,
              category: "Header",
            },
            {
              key: "bmdc_reg",
              label: "Registration No.",
              value: "BMDC A-48291",
              confidence: 0.98,
              category: "Header",
            },
            {
              key: "patient_name",
              label: "Patient Name",
              value: "Rafiqul Islam (রফিকুল ইসলাম)",
              confidence: 0.95,
              category: "Patient",
              pii: true,
            },
            {
              key: "age_sex",
              label: "Age / Sex",
              value: "54Y / Male",
              confidence: 0.97,
              category: "Patient",
            },
            {
              key: "visit_date",
              label: "Prescription Date",
              value: "2026-12-04",
              confidence: 0.99,
              category: "Patient",
            },
            {
              key: "vitals",
              label: "Vitals & O/E",
              value: "BP 145/90 mmHg · Weight 74kg · Temp 100.4°F · SpO2 98% RA",
              confidence: 0.94,
              category: "Clinical",
            },
            {
              key: "diagnosis",
              label: "Diagnosis",
              value: "Acute URTI + Essential Hypertension (HTN)",
              confidence: 0.93,
              category: "Clinical",
            },
            {
              key: "investigations",
              label: "Lab Investigations",
              value: "CBC with ESR; Fasting Lipid Profile",
              confidence: 0.95,
              category: "Clinical",
            },
            {
              key: "contact_phone",
              label: "Clinic Contact",
              value: "+880 1711-004829",
              confidence: 0.98,
              category: "Header",
              pii: true,
            },
          ],
          lineItemsHeader: ["Medicine", "Strength", "Schedule", "Duration"],
          lineItems: [
            {
              id: "rx-1",
              columns: {
                Medicine: "Tab. Napa Extend (Paracetamol)",
                Strength: "665mg",
                Schedule: "1 + 0 + 1 (After meal)",
                Duration: "5 days",
              },
              confidence: 0.97,
            },
            {
              id: "rx-2",
              columns: {
                Medicine: "Tab. Azithrocin (Azithromycin)",
                Strength: "500mg",
                Schedule: "0 + 0 + 1 (After dinner)",
                Duration: "5 days",
              },
              confidence: 0.96,
            },
            {
              id: "rx-3",
              columns: {
                Medicine: "Tab. Monas (Montelukast)",
                Strength: "10mg",
                Schedule: "0 + 0 + 1 (At night)",
                Duration: "14 days",
              },
              confidence: 0.96,
            },
            {
              id: "rx-4",
              columns: {
                Medicine: "Cap. Sergel (Esomeprazole)",
                Strength: "20mg",
                Schedule: "1 + 0 + 1 (30 min before meal)",
                Duration: "14 days",
              },
              confidence: 0.95,
            },
            {
              id: "rx-5",
              columns: {
                Medicine: "Tab. Bizoran (Amlodipine/Olmesartan)",
                Strength: "5/20mg",
                Schedule: "0 + 0 + 1 (Continue daily)",
                Duration: "Ongoing",
              },
              confidence: 0.94,
            },
          ],
          rawTranscript: [
            "Dr. Mahmudul Hasan, MBBS, FCPS (Medicine) — Square Medical Center, Dhaka",
            "Patient: Rafiqul Islam (রফিকুল ইসলাম) | Age/Sex: 54Y / M | Date: 04 Dec 2026 | BP: 145/90, Wt: 74kg",
            "C/C: জ্বর ও কাশি - ৩ দিন, Dry cough & mild fever, Mild chest tightness",
            "O/E: Temp 100.4°F, SpO2 98% RA | Dx: Acute URTI + HTN",
            "Rx:",
            "1. Tab. Napa Extend 665mg — ১+০+১ (খাওয়ার পর) — ৫ দিন",
            "2. Tab. Azithrocin 500mg — ০+০+১ (রাতে খাবারের পর) — ৫ দিন",
            "3. Tab. Monas 10mg — ০+০+১ (রাতে) — ১৪ দিন",
            "4. Cap. Sergel 20mg — ১+০+১ (খাওয়ার ৩০ মিঃ আগে) — ১৪ দিন",
            "5. Tab. Bizoran 5/20mg — ০+০+১ — চলবে",
            "উপদেশ: কুসুম গরম পানি পান করবেন · ধূমপান সম্পূর্ণ নিষেধ · Follow-up after 7 days with CBC report",
          ].join("\n"),
          warnings: [
            "Verify prescription dosage schedule with a licensed pharmacist before dispensing.",
          ],
          provider: "demo",
          model: "kagoj-multilingual-demo-v1",
          processingMs: Date.now() - start,
        });
        return;
      }

      if (
        lower.includes("halkhata") ||
        lower.includes("ledger") ||
        lower.includes("khata") ||
        lower.includes("hisab")
      ) {
        resolve({
          documentType: "halkhata",
          documentTypeLabel: "Bengali Halkhata Ledger (হালখাতা)",
          title: "Halkhata Page #18 — M/s Padma Traders",
          detectedLanguages: ["Bangla (বাংলা)", "English"],
          isHandwritten: true,
          overallConfidence: 0.95,
          summary:
            "Traditional Bengali wholesale trade ledger (হালখাতা ১৪৩৩) from M/s Padma Traders recording 4 customer accounts totaling ৳1,23,300 billed, ৳88,500 collected (জমা), and ৳34,800 outstanding due (বাকি).",
          translatedSummary:
            "Chawkbazar wholesale rice, lentil, and oil ledger page 18 reconciled with cashier Md. Zahirul Haque.",
          fields: [
            {
              key: "business_name",
              label: "Merchant / Business",
              value: "মেসার্স পদ্মা ট্রেডার্স (M/s Padma Traders)",
              confidence: 0.99,
              category: "Header",
            },
            {
              key: "location",
              label: "Market Location",
              value: "চকবাজার, ঢাকা (Chawkbazar, Dhaka)",
              confidence: 0.98,
              category: "Header",
            },
            {
              key: "ledger_book_no",
              label: "Khata / Page No.",
              value: "HK-2026-04 · Page 18 (পাতা ১৮)",
              confidence: 0.97,
              category: "Header",
            },
            {
              key: "fiscal_year",
              label: "Bengali Year",
              value: "১৪৩৩ বঙ্গাব্দ (1433 BS)",
              confidence: 0.98,
              category: "Header",
            },
            {
              key: "total_billed",
              label: "Page Total Billed (মোট)",
              value: "BDT 123,300 (৳১,২৩,৩০০)",
              confidence: 0.96,
              category: "Totals",
            },
            {
              key: "total_paid",
              label: "Total Collected (জমা)",
              value: "BDT 88,500 (৳৮৮,৫০০)",
              confidence: 0.96,
              category: "Totals",
            },
            {
              key: "total_due",
              label: "Total Outstanding (বাকি)",
              value: "BDT 34,800 (৳৩৪,৮০০)",
              confidence: 0.96,
              category: "Totals",
            },
            {
              key: "cashier",
              label: "Cashier Signatory",
              value: "মোঃ জহিরুল হক (Md. Zahirul Haque)",
              confidence: 0.94,
              category: "Metadata",
            },
          ],
          lineItemsHeader: [
            "Date",
            "Customer & Particulars",
            "Total (৳)",
            "Paid / জমা (৳)",
            "Due / বাকি (৳)",
          ],
          lineItems: [
            {
              id: "hk-1",
              columns: {
                Date: "2026-12-01",
                "Customer & Particulars":
                  "Karim Store (Mirpur-10) — Miniket Rice 10 bags @ 3,200",
                "Total (৳)": "32,000",
                "Paid / জমা (৳)": "20,000",
                "Due / বাকি (৳)": "12,000",
              },
              confidence: 0.96,
            },
            {
              id: "hk-2",
              columns: {
                Date: "2026-12-02",
                "Customer & Particulars":
                  "Rahman Varieties (Uttara) — Soybean Oil 5 cartons + Lentils 2 bags",
                "Total (৳)": "28,500",
                "Paid / জমা (৳)": "28,500",
                "Due / বাকি (৳)": "0 (Settled)",
              },
              confidence: 0.97,
            },
            {
              id: "hk-3",
              columns: {
                Date: "2026-12-03",
                "Customer & Particulars":
                  "Al-Madina General Store — Flour 8 bags + Sugar 3 bags (+5,000 prev due)",
                "Total (৳)": "41,200",
                "Paid / জমা (৳)": "25,000",
                "Due / বাকি (৳)": "16,200",
              },
              confidence: 0.93,
            },
            {
              id: "hk-4",
              columns: {
                Date: "2026-12-04",
                "Customer & Particulars":
                  "Shapla Super Shop (Dhanmondi) — Nazirshail Rice 6 bags @ 3,600",
                "Total (৳)": "21,600",
                "Paid / জমা (৳)": "15,000",
                "Due / বাকি (৳)": "6,600",
              },
              confidence: 0.95,
            },
          ],
          rawTranscript: [
            "শুভ হালখাতা · ১৪৩৩ বঙ্গাব্দ — মেসার্স পদ্মা ট্রেডার্স, চকবাজার, ঢাকা",
            "খাতা নং: HK-2026-04 · পাতা: ১৮",
            "০১/১২/২৬ | করিম স্টোর (মিরপুর-১০) — মিনিকেট চাল ১০ বস্তা @ ৩,২০০ | মোট: ৩২,০০০ | জমা: ২০,০০০ | বাকি: ১২,০০০",
            "০২/১২/২৬ | রহমান ভ্যারাইটিজ (উত্তরা) — সয়াবিন তেল ৫ কার্টুন + মসুর ডাল ২ বস্তা | মোট: ২৮,৫০০ | জমা: ২৮,৫০০ | বাকি: ০ (শোধ)",
            "০৩/১২/২৬ | আল-মদিনা জেনারেল স্টোর — আটা ৮ বস্তা + চিনি ৩ বস্তা (পূর্বের বাকি ৫,০০০) | মোট: ৪১,২০০ | জমা: ২৫,০০০ | বাকি: ১৬,২০০",
            "০৪/১২/২৬ | শাপলা সুপার শপ (ধানমন্ডি) — নাজিরশাইল চাল ৬ বস্তা @ ৩,৬০০ | মোট: ২১,৬০০ | জমা: ১৫,০০০ | বাকি: ৬,৬০০",
            "সর্বমোট হিসাব: মোট ১,২৩,৩০০ | জমা ৮৮,৫০০ | বাকি ৩৪,৮০০",
          ].join("\n"),
          warnings: [
            "Arithmetic cross-check passed: Total (123,300) − Paid (88,500) = Due (34,800).",
          ],
          provider: "demo",
          model: "kagoj-multilingual-demo-v1",
          processingMs: Date.now() - start,
        });
        return;
      }

      // Default / Handwritten Note / General Document
      resolve({
        documentType: "handwritten_note",
        documentTypeLabel: "Multilingual Handwritten Note",
        title: `Extracted Note — ${input.fileName}`,
        detectedLanguages: ["English", "Bangla (বাংলা)"],
        isHandwritten: true,
        overallConfidence: 0.93,
        summary:
          "Bilingual field audit and depot supply note from Sylhet Depot documenting cold storage telemetry, 48 verified tea leaf crates, urgent diesel restock, and 3 tracked action items.",
        fields: [
          {
            key: "document_title",
            label: "Subject",
            value: "Field Audit & Supply Note — Sylhet Depot",
            confidence: 0.97,
            category: "Header",
          },
          {
            key: "inspector",
            label: "Inspector / Author",
            value: "Tanvir Ahmed (তানভীর আহমেদ)",
            confidence: 0.96,
            category: "Header",
            pii: true,
          },
          {
            key: "audit_date",
            label: "Date",
            value: "2026-12-04",
            confidence: 0.98,
            category: "Header",
          },
          {
            key: "reference_code",
            label: "Reference Code",
            value: "SYL-2026-Q4",
            confidence: 0.97,
            category: "Metadata",
          },
          {
            key: "restock_budget",
            label: "Estimated Restock Budget",
            value: "BDT 64,200",
            confidence: 0.95,
            category: "Totals",
          },
          {
            key: "contact_phone",
            label: "Contact Number",
            value: "+880 1819-552310",
            confidence: 0.96,
            category: "Metadata",
            pii: true,
          },
        ],
        lineItemsHeader: ["Type", "Description", "Status / Value"],
        lineItems: [
          {
            id: "note-1",
            columns: {
              Type: "Inspection",
              Description: "Cold Storage Unit #2 Temperature",
              "Status / Value": "4.2°C (Normal)",
            },
            confidence: 0.96,
          },
          {
            id: "note-2",
            columns: {
              Type: "Inventory",
              Description: "Tea Leaf (চা পাতা) Lot #SL-409",
              "Status / Value": "48 crates verified",
            },
            confidence: 0.95,
          },
          {
            id: "note-3",
            columns: {
              Type: "Urgent Action",
              Description: "Order diesel for backup generator",
              "Status / Value": "120L ASAP",
            },
            confidence: 0.94,
          },
          {
            id: "note-4",
            columns: {
              Type: "Action Item",
              Description: "Replace humidity sensor in Bay B",
              "Status / Value": "Pending (Est. ৳8,500)",
            },
            confidence: 0.93,
          },
          {
            id: "note-5",
            columns: {
              Type: "Action Item",
              Description: "Verify barcode scanner sync with ERP",
              "Status / Value": "Completed",
            },
            confidence: 0.97,
          },
        ],
        rawTranscript: [
          "Field Audit & Supply Note — Sylhet Depot",
          "Date: 04 Dec 2026 · Inspector: Tanvir Ahmed (তানভীর আহমেদ)",
          "1. Cold Storage Unit #2 temp checked: 4.2°C (Normal)",
          "2. চা পাতা (Tea Leaf) Lot #SL-409: 48 crates verified",
          "3. Generator fuel level low — order 120L diesel ASAP",
          "4. Dispatch truck #DHK-MA-14-8821 arrives at 6:30 PM",
          "Action Items (জরুরি করণীয়):",
          "[ ] Send signed challan to Head Office Finance",
          "[ ] Replace humidity sensor in Bay B (Est. ৳8,500)",
          "[x] Verify barcode scanner sync with ERP",
          "Estimated Restock Budget: BDT 64,200 | Contact: +880 1819-552310 | Ref: SYL-2026-Q4",
        ].join("\n"),
        warnings: [
          "Running in Demo Extraction Mode — set GEMINI_API_KEY in .env.local for live multimodal handwriting extraction on arbitrary uploads.",
        ],
        provider: "demo",
        model: "kagoj-multilingual-demo-v1",
        processingMs: Date.now() - start,
      });
    }, 450);
  });
}

export async function extractDocumentData(
  input: ExtractionInput
): Promise<ExtractionResult> {
  const { provider } = getActiveExtractionProvider();
  if (provider === "gemini" && !input.forceDemo) {
    return runGeminiExtraction(input);
  }
  return runDemoExtraction(input);
}

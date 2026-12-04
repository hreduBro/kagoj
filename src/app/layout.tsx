import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kagoj (কাগজ) — Zero-Leak Document & Handwriting Intelligence",
  description:
    "End-to-end encrypted monolith & API service for extracting structured data from handwritten doctor prescriptions, Bengali halkhata ledgers, multilingual notes, images, and PDFs.",
  icons: {
    icon: "/brand/kagoj-mark.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="font-sans antialiased bg-[#FAF8F4] text-[#141A23] selection:bg-[#0F766E]/20 selection:text-[#141A23]">
        {children}
      </body>
    </html>
  );
}

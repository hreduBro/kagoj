"use client";

import React from "react";

export function KagojMark({
  className = "w-9 h-9",
}: {
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 128 128"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Kagoj Logo Mark"
    >
      <rect width="128" height="128" rx="28" fill="#FAF8F4" />
      <path d="M30 22H78L98 42V88L78 106H30V22Z" fill="#141A23" />
      <path
        d="M78 22V42H98V88L78 106V88H98L52 106H30V58L58 84L78 42V22Z"
        fill="#0F766E"
        opacity="0.95"
      />
      <path d="M78 22L98 42H78V22Z" fill="#1E293B" />
      <path d="M98 88L78 106V88H98Z" fill="#14B8A6" />
      <path d="M64 41L79 68L72 86H56L49 68L64 41Z" fill="#FAF8F4" />
      <rect x="62.75" y="41" width="2.5" height="23" fill="#141A23" />
      <circle cx="64" cy="67" r="4.5" fill="#141A23" />
      <path d="M61.8 69.5L60.2 79H67.8L66.2 69.5H61.8Z" fill="#141A23" />
      <circle cx="64" cy="37" r="4.5" fill="#C2410C" />
    </svg>
  );
}

export function KagojWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div className="rounded-xl overflow-hidden border border-[#E5DFD3] shadow-xs shrink-0">
        <KagojMark className={compact ? "w-8 h-8" : "w-10 h-10"} />
      </div>
      <div className="leading-tight">
        <div className="flex items-baseline gap-1.5">
          <span className="font-serif text-xl font-bold tracking-tight text-[#141A23]">
            Kagoj
          </span>
          <span className="text-sm font-semibold text-[#0F766E]">কাগজ</span>
        </div>
        {!compact && (
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#78716C]">
            Zero-Leak Vault OCR
          </p>
        )}
      </div>
    </div>
  );
}

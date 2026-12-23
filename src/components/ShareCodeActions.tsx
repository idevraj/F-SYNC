"use client";

import { useState } from "react";
import { Check, Copy, Link2, Share2 } from "lucide-react";

interface ShareCodeActionsProps {
  code: string;
  tier: "small" | "large";
}

export function buildDownloadShareUrl(code: string, tier: "small" | "large"): string {
  if (typeof window === "undefined") {
    return `/?code=${encodeURIComponent(code)}&tier=${tier}`;
  }
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("code", code);
  url.searchParams.set("tier", tier);
  return url.toString();
}

export function ShareCodeActions({ code, tier }: ShareCodeActionsProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [sharedPrompt, setSharedPrompt] = useState(false);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      setCopiedCode(false);
    }
  };

  const handleCopyLink = async () => {
    const shareUrl = buildDownloadShareUrl(code, tier);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      setCopiedLink(false);
    }
  };

  const handleShareLink = async () => {
    const shareUrl = buildDownloadShareUrl(code, tier);
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "F-SYNC File Download",
          text: `Download my file on F-SYNC using code ${code}:`,
          url: shareUrl,
        });
        setSharedPrompt(true);
        setTimeout(() => setSharedPrompt(false), 1800);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
      }
    }
    await handleCopyLink();
  };

  const accentIcon = tier === "large" ? "text-cyan-200" : "text-amber-200";

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
      <button
        type="button"
        onClick={() => void handleCopyCode()}
        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-bold tracking-wide text-white transition hover:bg-white/15 active:scale-[0.98]"
      >
        {copiedCode ? (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-300" />
            <span className="text-emerald-200">Code Copied</span>
          </>
        ) : (
          <>
            <Copy className={`h-3.5 w-3.5 ${accentIcon}`} />
            <span>Copy Code</span>
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => void handleCopyLink()}
        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-bold tracking-wide text-white transition hover:bg-white/15 active:scale-[0.98]"
      >
        {copiedLink ? (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-300" />
            <span className="text-emerald-200">Link Copied</span>
          </>
        ) : (
          <>
            <Link2 className={`h-3.5 w-3.5 ${accentIcon}`} />
            <span>Copy Link</span>
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => void handleShareLink()}
        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-cyan-300/35 bg-cyan-400/14 px-3.5 py-1.5 text-xs font-bold tracking-wide text-cyan-100 transition hover:bg-cyan-400/22 active:scale-[0.98]"
      >
        {sharedPrompt ? (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-300" />
            <span className="text-emerald-200">Shared</span>
          </>
        ) : (
          <>
            <Share2 className="h-3.5 w-3.5 text-cyan-200" />
            <span>Share Link</span>
          </>
        )}
      </button>
    </div>
  );
}

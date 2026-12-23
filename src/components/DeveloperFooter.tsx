"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";

type VerifyStage = "idle" | "buffering" | "verified";

export function DeveloperFooter() {
  const [stage, setStage] = useState<VerifyStage>("idle");
  const bufferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = () => {
    if (bufferTimerRef.current) {
      clearTimeout(bufferTimerRef.current);
      bufferTimerRef.current = null;
    }
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearTimers();
  }, []);

  const handleClick = () => {
    if (stage === "buffering") return;
    if (stage === "verified") {
      clearTimers();
      setStage("idle");
      return;
    }

    clearTimers();
    setStage("buffering");

    bufferTimerRef.current = setTimeout(() => {
      setStage("verified");
      resetTimerRef.current = setTimeout(() => {
        setStage("idle");
      }, 5500);
    }, 950);
  };

  return (
    <footer className="relative z-10 mt-5 sm:mt-7 flex justify-center">
      <button
        type="button"
        onClick={handleClick}
        aria-live="polite"
        className={`group relative overflow-hidden rounded-full border backdrop-blur-md px-4 py-2 text-[11px] font-mono tracking-wider transition-all duration-300 active:scale-[0.98] ${
          stage === "verified"
            ? "dev-verified-pop border-emerald-300/45 bg-emerald-500/15 text-emerald-100 shadow-lg shadow-emerald-950/30"
            : stage === "buffering"
              ? "border-amber-300/40 bg-amber-400/12 text-amber-100"
              : "border-white/10 bg-white/[0.03] text-white/45 hover:border-white/25 hover:bg-white/[0.07] hover:text-white/80"
        }`}
      >
        {/* Continuous shimmering sweep in idle state */}
        {stage === "idle" && (
          <span
            aria-hidden="true"
            className="copyright-shimmer pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-amber-200/20 to-transparent"
          />
        )}

        {/* Buffering bar animation while verifying */}
        {stage === "buffering" && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-white/10"
          >
            <span className="dev-buffer-bar block h-full w-1/2 rounded-full bg-gradient-to-r from-amber-300 via-orange-400 to-cyan-300" />
          </span>
        )}

        <span className="relative z-10 inline-flex items-center gap-2 whitespace-nowrap">
          {stage === "buffering" ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
              <span className="font-bold">Verifying Developer ID...</span>
            </>
          ) : stage === "verified" ? (
            <>
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
              <span className="font-extrabold">
                Developer ID Verified • Devraj Singh
              </span>
            </>
          ) : (
            <span className="font-semibold">
              © All Rights Reserved to Devraj Singh : 2027
            </span>
          )}
        </span>
      </button>
    </footer>
  );
}

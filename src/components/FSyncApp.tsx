"use client";

import { useState } from "react";
import { ArrowDownToLine, Send } from "lucide-react";
import { ReceivePanel } from "./ReceivePanel";
import { SendPanel } from "./SendPanel";

type Mode = "send" | "receive";

export function FSyncApp() {
  const [mode, setMode] = useState<Mode>("send");
  const [hasSwitched, setHasSwitched] = useState(false);

  const handleModeChange = (nextMode: Mode) => {
    if (nextMode === mode) return;
    setHasSwitched(true);
    setMode(nextMode);
  };

  const panelFlipClass = !hasSwitched
    ? ""
    : mode === "receive"
      ? "tab-flip-right"
      : "tab-flip-left";

  return (
    <div className="relative min-h-[100dvh] w-full bg-[#07080d] flex flex-col px-3.5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-10 lg:px-12 select-none">
      {/* Static single-layer GPU-friendly gradient + sand backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage: [
            "radial-gradient(62% 54% at 14% 10%, rgba(245, 158, 11, 0.28) 0%, rgba(234, 88, 12, 0.12) 45%, transparent 74%)",
            "radial-gradient(58% 58% at 92% 42%, rgba(168, 85, 247, 0.26) 0%, rgba(99, 102, 241, 0.12) 46%, transparent 74%)",
            "radial-gradient(55% 52% at 46% 96%, rgba(20, 184, 166, 0.22) 0%, rgba(14, 165, 233, 0.1) 46%, transparent 74%)",
          ].join(", "),
        }}
      >
        <div className="sand-texture absolute inset-0" />
      </div>

      {/* Main Content: my-auto safely centers without clipping overflow when scrolling */}
      <div className="relative z-10 mx-auto my-auto w-full max-w-md sm:max-w-xl lg:max-w-6xl flex flex-col lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:items-center lg:gap-14">
        {/* Minimal Brand Title: Top-centered on Phone; Right-aligned on PC */}
        <header className="order-1 mb-5 sm:mb-8 lg:mb-0 lg:order-2 flex flex-col items-center text-center lg:items-end lg:text-right">
          <h1 className="whitespace-nowrap font-display text-4xl sm:text-6xl lg:text-6xl xl:text-7xl font-extrabold tracking-[-0.04em] bg-gradient-to-br from-white via-amber-100 to-orange-300 bg-clip-text text-transparent">
            F-SYNC
          </h1>
          <p className="mt-1.5 lg:mt-3 font-mono text-xs sm:text-sm font-semibold tracking-widest text-white/55 uppercase">
            4-Digit Drop • 10m Expiry
          </p>
        </header>

        {/* Main GlassUI Panel: Centered on Phone; Left side on PC */}
        <main className="order-2 lg:order-1 w-full glass-panel rounded-[1.6rem] sm:rounded-[2rem] p-4 sm:p-8 lg:border-l-2 lg:border-l-amber-300/55 relative overflow-hidden">
          <div className="relative z-10">
            {/* Sliding-Pill Mode Switcher */}
            <div className="relative grid grid-cols-2 rounded-2xl border border-white/12 bg-black/30 p-1 sm:p-1.5 mb-5 sm:mb-7">
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute top-1 bottom-1 left-1 sm:top-1.5 sm:bottom-1.5 sm:left-1.5 w-[calc(50%-0.25rem)] sm:w-[calc(50%-0.375rem)] rounded-xl transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  mode === "send"
                    ? "translate-x-0 bg-gradient-to-r from-amber-300/95 via-orange-400/95 to-fuchsia-400/95 shadow-lg shadow-orange-950/30"
                    : "translate-x-full bg-gradient-to-r from-cyan-300/95 via-sky-400/95 to-indigo-400/95 shadow-lg shadow-cyan-950/30"
                }`}
              />

              <button
                type="button"
                onClick={() => handleModeChange("send")}
                className={`relative z-10 flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-colors duration-200 active:scale-[0.98] ${
                  mode === "send" ? "text-slate-950" : "text-white/65 hover:text-white"
                }`}
              >
                <Send className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>SEND</span>
              </button>

              <button
                type="button"
                onClick={() => handleModeChange("receive")}
                className={`relative z-10 flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-colors duration-200 active:scale-[0.98] ${
                  mode === "receive" ? "text-slate-950" : "text-white/65 hover:text-white"
                }`}
              >
                <ArrowDownToLine className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>RECEIVE</span>
              </button>
            </div>

            <div key={mode} className={panelFlipClass}>
              {mode === "send" ? <SendPanel /> : <ReceivePanel />}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

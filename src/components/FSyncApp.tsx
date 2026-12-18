"use client";

import { useState } from "react";
import { ArrowDownToLine, Send, Sparkles, Timer, Trash2 } from "lucide-react";
import { ReceivePanel } from "./ReceivePanel";
import { SendPanel } from "./SendPanel";

type Mode = "send" | "receive";

export function FSyncApp() {
  const [mode, setMode] = useState<Mode>("send");

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#07080d] flex flex-col justify-center px-3.5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-10">
      {/* Sculpted multi-stop ambient gradient background */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="animate-aurora-slow absolute -top-32 -left-24 h-[22rem] w-[22rem] sm:h-[34rem] sm:w-[34rem] rounded-full opacity-55 blur-[100px] sm:blur-[120px]"
          style={{
            background:
              "radial-gradient(circle at 35% 35%, #f59e0b 0%, #ea580c 42%, transparent 72%)",
          }}
        />
        <div
          className="animate-aurora-reverse absolute top-1/4 -right-32 h-[24rem] w-[24rem] sm:h-[38rem] sm:w-[38rem] rounded-full opacity-50 blur-[105px] sm:blur-[130px]"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #a855f7 0%, #6366f1 45%, transparent 74%)",
          }}
        />
        <div
          className="animate-aurora-slow absolute -bottom-36 left-1/4 sm:left-1/3 h-[20rem] w-[20rem] sm:h-[32rem] sm:w-[32rem] rounded-full opacity-40 blur-[100px] sm:blur-[125px]"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #14b8a6 0%, #0ea5e9 45%, transparent 75%)",
          }}
        />
        {/* Warm mineral sand texture + fine speckle grain */}
        <div className="sand-texture absolute inset-0 opacity-95" />
        <div className="sand-speckle absolute inset-0 opacity-85" />
        {/* Subtle vignette to anchor center glass card */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at 50% 45%, transparent 25%, rgba(5, 6, 11, 0.72) 100%)",
          }}
        />
      </div>

      {/* Main Content */}
      <div className="relative z-10 mx-auto w-full max-w-md sm:max-w-xl flex flex-col justify-center">
        {/* Brand Header */}
        <header className="text-center mb-4 sm:mb-8">
          <div className="inline-flex items-center gap-1.5 sm:gap-2 rounded-full border border-white/18 bg-white/8 px-3 py-1 sm:px-3.5 sm:py-1.5 backdrop-blur-md mb-2.5 sm:mb-4">
            <Sparkles className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-amber-300" />
            <span className="text-[10px] sm:text-[11px] font-bold tracking-[0.18em] sm:tracking-[0.2em] text-amber-100/90 uppercase">
              Zero-Account Ephemeral Drop
            </span>
          </div>

          <h1 className="font-display text-4xl sm:text-6xl font-extrabold tracking-[-0.04em] bg-gradient-to-br from-white via-amber-100 to-orange-300 bg-clip-text text-transparent drop-shadow-[0_8px_30px_rgba(251,146,60,0.25)]">
            F-SYNC
          </h1>

          <p className="mt-1.5 sm:mt-2.5 text-[13px] sm:text-base font-medium text-white/65 max-w-[19rem] sm:max-w-md mx-auto leading-snug sm:leading-relaxed">
            Beam any file across devices with a{" "}
            <span className="font-bold text-white">4-digit code</span>. Auto-wiped
            after <span className="font-bold text-amber-200">10 minutes</span>.
          </p>
        </header>

        {/* Main GlassUI Card */}
        <main className="glass-panel rounded-[1.6rem] sm:rounded-[2rem] p-4 sm:p-8 relative overflow-hidden">
          {/* Subtle inner sand sheen on glass */}
          <div
            aria-hidden="true"
            className="sand-texture pointer-events-none absolute inset-0 opacity-25"
          />

          <div className="relative z-10">
            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-1.5 sm:gap-2 rounded-2xl border border-white/12 bg-black/30 p-1 sm:p-1.5 mb-5 sm:mb-7">
              <button
                type="button"
                onClick={() => setMode("send")}
                className={`flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-all duration-200 active:scale-[0.98] ${
                  mode === "send"
                    ? "bg-gradient-to-r from-amber-300/95 via-orange-400/95 to-fuchsia-400/95 text-slate-950 shadow-lg shadow-orange-950/30"
                    : "text-white/65 hover:text-white hover:bg-white/5"
                }`}
              >
                <Send className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>SEND FILE</span>
              </button>

              <button
                type="button"
                onClick={() => setMode("receive")}
                className={`flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-all duration-200 active:scale-[0.98] ${
                  mode === "receive"
                    ? "bg-gradient-to-r from-cyan-300/95 via-sky-400/95 to-indigo-400/95 text-slate-950 shadow-lg shadow-cyan-950/30"
                    : "text-white/65 hover:text-white hover:bg-white/5"
                }`}
              >
                <ArrowDownToLine className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>RECEIVE FILE</span>
              </button>
            </div>

            {mode === "send" ? <SendPanel /> : <ReceivePanel />}
          </div>
        </main>

        {/* Bottom Glass Trust Pills */}
        <footer className="mt-4 sm:mt-7 flex flex-wrap items-center justify-center gap-2 sm:gap-2.5 text-[10px] sm:text-[11px] font-bold tracking-wider text-white/60 uppercase">
          <span className="glass-subcard inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
            <Timer className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-amber-300" />
            10-Min Self-Destruct
          </span>
          <span className="glass-subcard inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
            <Trash2 className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-rose-300" />
            Auto-Purged DB &amp; Storage
          </span>
        </footer>
      </div>
    </div>
  );
}

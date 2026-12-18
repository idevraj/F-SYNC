"use client";

import { useState } from "react";
import { ArrowDownToLine, Send, Sparkles, Timer, Trash2 } from "lucide-react";
import { ReceivePanel } from "./ReceivePanel";
import { SendPanel } from "./SendPanel";

type Mode = "send" | "receive";

export function FSyncApp() {
  const [mode, setMode] = useState<Mode>("send");

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#07080d] flex flex-col justify-center px-3 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-10">
      {/* Sculpted multi-stop ambient gradient background */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="animate-aurora-slow absolute -top-32 -left-24 h-[22rem] w-[22rem] sm:h-[34rem] sm:w-[34rem] rounded-full opacity-55 blur-[72px] sm:blur-[110px]"
          style={{
            background:
              "radial-gradient(circle at 35% 35%, #f59e0b 0%, #ea580c 42%, transparent 70%)",
          }}
        />
        <div
          className="animate-aurora-reverse absolute top-1/4 -right-32 h-[24rem] w-[24rem] sm:h-[38rem] sm:w-[38rem] rounded-full opacity-50 blur-[76px] sm:blur-[115px]"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #a855f7 0%, #6366f1 45%, transparent 72%)",
          }}
        />
        <div
          className="animate-aurora-slow absolute -bottom-36 left-1/4 sm:left-1/3 h-[20rem] w-[20rem] sm:h-[32rem] sm:w-[32rem] rounded-full opacity-40 blur-[72px] sm:blur-[110px]"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #14b8a6 0%, #0ea5e9 45%, transparent 72%)",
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
        {/* Brand Header — Right-aligned terminal feel on Phone, centered on Desktop */}
        <header className="mb-4 sm:mb-8 flex flex-col items-end text-right pl-6 sm:pl-0 sm:items-center sm:text-center">
          <div className="inline-flex items-center gap-1.5 sm:gap-2 rounded-full border border-white/18 bg-white/8 px-3 py-1 sm:px-3.5 sm:py-1.5 backdrop-blur-md mb-2 sm:mb-4">
            <Sparkles className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-amber-300" />
            <span className="font-mono sm:font-sans text-[10px] sm:text-[11px] font-bold tracking-[0.14em] sm:tracking-[0.2em] text-amber-100/90 uppercase">
              Zero-Account Ephemeral Drop
            </span>
          </div>

          <h1 className="font-display text-4xl sm:text-6xl font-extrabold tracking-[-0.04em] bg-gradient-to-br from-white via-amber-100 to-orange-300 bg-clip-text text-transparent drop-shadow-[0_8px_30px_rgba(251,146,60,0.25)]">
            F-SYNC
          </h1>

          <p className="mt-1.5 sm:mt-2.5 text-[12.5px] sm:text-base font-medium text-white/65 max-w-[17.5rem] sm:max-w-md leading-snug sm:leading-relaxed">
            Beam any file across devices with a{" "}
            <span className="font-bold text-white">4-digit code</span>. Auto-wiped
            after <span className="font-bold text-amber-200">10 minutes</span>.
          </p>
        </header>

        {/* Main GlassUI Card — Docked Left on Phone with terminal rail accent, centered on Desktop */}
        <main className="glass-panel w-[93%] mr-auto ml-0 rounded-l-2xl rounded-r-[1.65rem] border-l-2 border-l-amber-300/60 p-4 sm:w-full sm:mx-auto sm:rounded-[2rem] sm:border-l sm:border-l-white/16 sm:p-8 relative overflow-hidden transition-all duration-300 ease-out">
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
                className={`flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-all duration-300 ease-out active:scale-[0.97] ${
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
                className={`flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-all duration-300 ease-out active:scale-[0.97] ${
                  mode === "receive"
                    ? "bg-gradient-to-r from-cyan-300/95 via-sky-400/95 to-indigo-400/95 text-slate-950 shadow-lg shadow-cyan-950/30"
                    : "text-white/65 hover:text-white hover:bg-white/5"
                }`}
              >
                <ArrowDownToLine className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <span>RECEIVE FILE</span>
              </button>
            </div>

            <div key={mode} className="tab-panel-enter">
              {mode === "send" ? <SendPanel /> : <ReceivePanel />}
            </div>
          </div>
        </main>

        {/* Bottom Glass Trust Pills — Right-aligned on Phone, centered on Desktop */}
        <footer className="mt-4 sm:mt-7 flex flex-col items-end text-right gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-center sm:gap-2.5 text-[10px] sm:text-[11px] font-bold tracking-wider text-white/60 uppercase">
          <span className="glass-subcard inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-mono sm:font-sans">
            <Timer className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-amber-300" />
            10-Min Self-Destruct
          </span>
          <span className="glass-subcard inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-mono sm:font-sans">
            <Trash2 className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-rose-300" />
            Auto-Purged DB &amp; Storage
          </span>
        </footer>
      </div>
    </div>
  );
}

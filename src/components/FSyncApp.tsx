"use client";

import { useState } from "react";
import { ArrowDownToLine, Send, Sparkles, Timer, Trash2 } from "lucide-react";
import { ReceivePanel } from "./ReceivePanel";
import { SendPanel } from "./SendPanel";

type Mode = "send" | "receive";

export function FSyncApp() {
  const [mode, setMode] = useState<Mode>("send");

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#f4efe8] flex flex-col justify-center px-3.5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-10 lg:px-12">
      {/* Lighter sculpted multi-stop ambient gradient background (same amber, violet & teal palette) */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="animate-aurora-slow absolute -top-32 -left-24 h-[24rem] w-[24rem] sm:h-[36rem] sm:w-[36rem] rounded-full opacity-75 blur-[72px] sm:blur-[110px]"
          style={{
            background:
              "radial-gradient(circle at 35% 35%, #fbbf24 0%, #fb923c 44%, transparent 72%)",
          }}
        />
        <div
          className="animate-aurora-reverse absolute top-1/4 -right-32 h-[26rem] w-[26rem] sm:h-[40rem] sm:w-[40rem] rounded-full opacity-65 blur-[76px] sm:blur-[115px]"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #c084fc 0%, #818cf8 45%, transparent 74%)",
          }}
        />
        <div
          className="animate-aurora-slow absolute -bottom-36 left-1/4 sm:left-1/3 h-[22rem] w-[22rem] sm:h-[34rem] sm:w-[34rem] rounded-full opacity-60 blur-[72px] sm:blur-[110px]"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #2dd4bf 0%, #38bdf8 46%, transparent 74%)",
          }}
        />
        {/* Warm mineral sand texture + sunlit speckle grain */}
        <div className="sand-texture absolute inset-0 opacity-90" />
        <div className="sand-speckle absolute inset-0 opacity-90" />
        {/* Soft warm sand edge vignette */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at 50% 45%, transparent 35%, rgba(235, 226, 214, 0.55) 100%)",
          }}
        />
      </div>

      {/* Main Content: Normal centered stack on Phone/Tablet; Left-Panel / Right-Text Terminal layout on PC */}
      <div className="relative z-10 mx-auto w-full max-w-md sm:max-w-xl lg:max-w-5xl xl:max-w-6xl flex flex-col lg:grid lg:grid-cols-[minmax(0,1.06fr)_minmax(0,0.94fr)] lg:grid-rows-[1fr_auto] lg:items-center lg:gap-x-14 lg:gap-y-6">
        {/* Written Header: Top-centered on Phone; Right-aligned on PC */}
        <header className="order-1 mb-4 sm:mb-8 lg:mb-0 lg:col-start-2 lg:row-start-1 lg:self-end flex flex-col items-center text-center lg:items-end lg:text-right">
          <div className="inline-flex items-center gap-1.5 sm:gap-2 rounded-full border border-slate-900/12 bg-white/65 px-3 py-1 sm:px-3.5 sm:py-1.5 backdrop-blur-md shadow-sm mb-2.5 sm:mb-4">
            <Sparkles className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-amber-600" />
            <span className="text-[10px] sm:text-[11px] lg:font-mono font-bold tracking-[0.18em] sm:tracking-[0.2em] text-amber-900 uppercase">
              Zero-Account Ephemeral Drop
            </span>
          </div>

          <h1 className="font-display text-4xl sm:text-6xl lg:text-7xl font-extrabold tracking-[-0.04em] bg-gradient-to-br from-slate-950 via-amber-900 to-orange-600 bg-clip-text text-transparent drop-shadow-[0_6px_24px_rgba(234,88,12,0.14)]">
            F-SYNC
          </h1>

          <p className="mt-1.5 sm:mt-2.5 lg:mt-4 text-[13px] sm:text-base lg:text-lg font-medium text-slate-600 max-w-[19rem] sm:max-w-md lg:max-w-md leading-snug sm:leading-relaxed">
            Beam any file across devices with a{" "}
            <span className="font-bold text-slate-950">4-digit code</span>. Auto-wiped
            after <span className="font-bold text-amber-700">10 minutes</span>.
          </p>

          {/* PC-only clean terminal specs */}
          <div className="hidden lg:flex flex-col items-end gap-1.5 mt-6 font-mono text-xs font-semibold text-slate-600 border-r-2 border-amber-500/60 pr-4">
            <span>
              <span className="text-amber-600">&gt;</span> AUTH: NONE (4-DIGIT PIN ONLY)
            </span>
            <span>
              <span className="text-cyan-700">&gt;</span> TTL: 10:00 AUTO-PURGE STORAGE + DB
            </span>
            <span>
              <span className="text-emerald-700">&gt;</span> LIMIT: 50 MB DIRECT SIGNED STREAM
            </span>
          </div>
        </header>

        {/* Main GlassUI Panel: Centered full-width on Phone; Left side on PC */}
        <main className="order-2 lg:col-start-1 lg:row-start-1 lg:row-span-2 w-full glass-panel rounded-[1.6rem] sm:rounded-[2rem] p-4 sm:p-8 lg:border-l-2 lg:border-l-amber-500/65 relative overflow-hidden transition-all duration-300 ease-out">
          {/* Subtle inner sand sheen on glass */}
          <div
            aria-hidden="true"
            className="sand-texture pointer-events-none absolute inset-0 opacity-20"
          />

          <div className="relative z-10">
            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-1.5 sm:gap-2 rounded-2xl border border-slate-900/10 bg-slate-900/[0.05] p-1 sm:p-1.5 mb-5 sm:mb-7">
              <button
                type="button"
                onClick={() => setMode("send")}
                className={`flex min-h-[44px] items-center justify-center gap-1.5 sm:gap-2 rounded-xl py-2.5 sm:py-3 text-xs sm:text-sm font-extrabold tracking-wide transition-all duration-300 ease-out active:scale-[0.97] ${
                  mode === "send"
                    ? "bg-gradient-to-r from-amber-400 via-orange-400 to-fuchsia-400 text-slate-950 shadow-md shadow-orange-500/20"
                    : "text-slate-600 hover:text-slate-950 hover:bg-white/60"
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
                    ? "bg-gradient-to-r from-cyan-300 via-sky-400 to-indigo-400 text-slate-950 shadow-md shadow-cyan-500/20"
                    : "text-slate-600 hover:text-slate-950 hover:bg-white/60"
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

        {/* Bottom Trust Pills: Centered on Phone; Right-aligned on PC */}
        <footer className="order-3 mt-4 sm:mt-7 lg:mt-0 lg:col-start-2 lg:row-start-2 lg:self-start flex flex-wrap items-center justify-center lg:justify-end gap-2 sm:gap-2.5 text-[10px] sm:text-[11px] font-bold tracking-wider text-slate-700 uppercase">
          <span className="glass-subcard inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 lg:font-mono">
            <Timer className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-amber-600" />
            10-Min Self-Destruct
          </span>
          <span className="glass-subcard inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 lg:font-mono">
            <Trash2 className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-rose-600" />
            Auto-Purged DB &amp; Storage
          </span>
        </footer>
      </div>
    </div>
  );
}

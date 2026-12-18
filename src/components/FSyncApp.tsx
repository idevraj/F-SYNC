"use client";

import { useState } from "react";
import { ArrowDownToLine, Send } from "lucide-react";
import { ReceivePanel } from "./ReceivePanel";
import { SendPanel } from "./SendPanel";

type Mode = "send" | "receive";

export function FSyncApp() {
  const [mode, setMode] = useState<Mode>("send");

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#07080d] flex flex-col justify-center px-3.5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-10 lg:px-12">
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
        {/* Subtle vignette */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at 50% 45%, transparent 25%, rgba(5, 6, 11, 0.72) 100%)",
          }}
        />
      </div>

      {/* Main Content: Centered on Phone; Left-Panel / Right-Title on PC */}
      <div className="relative z-10 mx-auto w-full max-w-md sm:max-w-xl lg:max-w-6xl flex flex-col lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:items-center lg:gap-14">
        {/* Minimal Brand Title: Top-centered on Phone; Right-aligned on PC */}
        <header className="order-1 mb-5 sm:mb-8 lg:mb-0 lg:order-2 flex flex-col items-center text-center lg:items-end lg:text-right">
          <h1 className="whitespace-nowrap font-display text-4xl sm:text-6xl lg:text-6xl xl:text-7xl font-extrabold tracking-[-0.04em] bg-gradient-to-br from-white via-amber-100 to-orange-300 bg-clip-text text-transparent drop-shadow-[0_8px_30px_rgba(251,146,60,0.25)]">
            F-SYNC
          </h1>
          <p className="mt-1.5 lg:mt-3 font-mono text-xs sm:text-sm font-semibold tracking-widest text-white/55 uppercase">
            4-Digit Drop • 10m Expiry
          </p>
        </header>

        {/* Main GlassUI Panel: Centered on Phone; Left side on PC */}
        <main className="order-2 lg:order-1 w-full glass-panel rounded-[1.6rem] sm:rounded-[2rem] p-4 sm:p-8 lg:border-l-2 lg:border-l-amber-300/55 relative overflow-hidden transition-all duration-300 ease-out">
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
                <span>SEND</span>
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
                <span>RECEIVE</span>
              </button>
            </div>

            <div key={mode} className="tab-panel-enter">
              {mode === "send" ? <SendPanel /> : <ReceivePanel />}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

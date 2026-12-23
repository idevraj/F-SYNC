"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { ArrowDownToLine, ArrowLeftRight, HardDrive, Send, Zap } from "lucide-react";
import { DeveloperFooter } from "./DeveloperFooter";
import { LargeFileReceivePanel } from "./LargeFileReceivePanel";
import { LargeFileSendPanel } from "./LargeFileSendPanel";
import { PwaManager } from "./PwaManager";
import { ReceivePanel } from "./ReceivePanel";
import { SendPanel } from "./SendPanel";

type Mode = "send" | "receive";
type TransferTier = "small" | "large";

export function FSyncApp() {
  const [tier, setTier] = useState<TransferTier>("small");
  const [hasSwitchedTier, setHasSwitchedTier] = useState(false);
  const [mode, setMode] = useState<Mode>("send");
  const [hasSwitchedMode, setHasSwitchedMode] = useState(false);
  const [pendingLargeFiles, setPendingLargeFiles] = useState<File[]>([]);
  const [pendingReceiveCode, setPendingReceiveCode] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const rawCode = params.get("code")?.trim() ?? "";
    const rawTier = params.get("tier")?.trim().toLowerCase() ?? "";
    const rawMode = params.get("mode")?.trim().toLowerCase() ?? "";
    if (/^\d{4}$/.test(rawCode)) {
      setPendingReceiveCode(rawCode);
      setMode("receive");
      if (rawTier === "large") {
        setTier("large");
      } else if (rawTier === "small") {
        setTier("small");
      }
      window.history.replaceState(null, "", window.location.pathname);
    } else if (rawMode === "receive" || rawMode === "send") {
      setMode(rawMode);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  const consumePendingReceiveCode = useCallback(() => {
    setPendingReceiveCode(null);
  }, []);

  const switchTierWithCode = useCallback((nextTier: TransferTier, code: string) => {
    setPendingReceiveCode(code);
    setHasSwitchedTier(true);
    setHasSwitchedMode(false);
    setMode("receive");
    setTier(nextTier);
  }, []);

  const handleModeChange = (nextMode: Mode) => {
    if (nextMode === mode) return;
    setHasSwitchedMode(true);
    setMode(nextMode);
  };

  const switchToTier = useCallback(
    (nextTier: TransferTier) => {
      if (nextTier === tier) return;
      setHasSwitchedTier(true);
      setHasSwitchedMode(false);
      setTier(nextTier);
    },
    [tier]
  );

  const handleSwitchToLargeWithFiles = useCallback((files: File[]) => {
    setPendingLargeFiles(files);
    setHasSwitchedTier(true);
    setHasSwitchedMode(false);
    setMode("send");
    setTier("large");
  }, []);

  const consumePendingLargeFiles = useCallback(() => {
    setPendingLargeFiles([]);
  }, []);

  const handleSwitchToLarge = useCallback(
    (code?: string) => {
      if (code) {
        switchTierWithCode("large", code);
      } else {
        switchToTier("large");
      }
    },
    [switchTierWithCode, switchToTier]
  );

  const handleSwitchToSmall = useCallback(
    (code?: string) => {
      if (code) {
        switchTierWithCode("small", code);
      } else {
        switchToTier("small");
      }
    },
    [switchTierWithCode, switchToTier]
  );

  const tierAnimClass = !hasSwitchedTier
    ? ""
    : tier === "large"
      ? "tier-to-large"
      : "tier-to-small";

  const panelFlipClass = !hasSwitchedMode
    ? ""
    : mode === "receive"
      ? "tab-flip-right"
      : "tab-flip-left";

  const isLarge = tier === "large";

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

      {/* Main Content:
          Phone (< lg): Header -> Tier Button (upper side of panel) -> GlassUI Panel
          PC (>= lg): Left = Centered Header + Tier Button; Right = Centered GlassUI Panel */}
      <div className="relative z-10 mx-auto my-auto w-full max-w-md sm:max-w-xl lg:max-w-6xl flex flex-col lg:grid lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:items-center lg:gap-14">
        <div className="contents lg:col-start-1 lg:flex lg:flex-col lg:items-center lg:justify-center lg:text-center lg:gap-5">
          {/* Brand Title + Logo */}
          <header className="order-1 mb-4 sm:mb-6 lg:mb-0 flex flex-col items-center text-center">
            <div className="flex items-center justify-center gap-3 sm:gap-4">
              <Image
                src="/icons/icon-192.png"
                alt="F-SYNC logo"
                width={52}
                height={52}
                priority
                className="h-10 w-10 sm:h-13 sm:w-13 lg:h-14 lg:w-14 rounded-2xl shadow-lg shadow-black/50 ring-1 ring-white/15"
              />
              <h1 className="whitespace-nowrap font-display text-4xl sm:text-6xl lg:text-6xl xl:text-7xl font-extrabold tracking-[-0.04em] bg-gradient-to-br from-white via-amber-100 to-orange-300 bg-clip-text text-transparent">
                F-SYNC
              </h1>
            </div>
            <p
              key={`sub-${tier}`}
              className="smooth-stage-enter mt-1.5 lg:mt-3 font-mono text-xs sm:text-sm font-semibold tracking-widest text-white/55 uppercase"
            >
              {isLarge ? "Share up to 500 MB • Cloud Stream" : "4-Digit Drop • 10m–24h Expiry"}
            </p>
          </header>

          {/* One-Click Tier Toggle Button: Upper side of panel on Phone; Left side below texts on PC */}
          <div className="order-2 mb-3.5 sm:mb-4 lg:mb-0 flex flex-col items-center gap-2.5">
            <button
              type="button"
              onClick={() => switchToTier(isLarge ? "small" : "large")}
              className={`group inline-flex min-h-[42px] items-center gap-2.5 rounded-full border px-4 py-2 text-xs font-extrabold tracking-wide transition-all duration-300 ease-out active:scale-[0.97] ${
                isLarge
                  ? "border-cyan-300/45 bg-cyan-400/15 text-cyan-100 shadow-lg shadow-cyan-950/30 hover:bg-cyan-400/22"
                  : "border-white/18 bg-white/8 text-white/85 hover:bg-white/14 hover:text-white"
              }`}
            >
              {isLarge ? (
                <>
                  <HardDrive className="h-3.5 w-3.5 text-cyan-300" />
                  <span>Large Files (500 MB)</span>
                </>
              ) : (
                <>
                  <Zap className="h-3.5 w-3.5 text-amber-300" />
                  <span>Small Files (≤50 MB)</span>
                </>
              )}
              <span className="h-3.5 w-px bg-white/20" />
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-white/65 group-hover:text-white">
                <ArrowLeftRight className="h-3 w-3 transition-transform duration-300 group-hover:rotate-180" />
                <span>{isLarge ? "Small Files" : "Up to 500 MB"}</span>
              </span>
            </button>
            <PwaManager />
          </div>
        </div>

        {/* Main GlassUI Panel: Centered below toggle on Phone; Right side (centered) on PC */}
        <main
          className={`order-3 lg:order-none lg:col-start-2 w-full glass-panel rounded-[1.6rem] sm:rounded-[2rem] p-4 sm:p-8 relative overflow-hidden transition-colors duration-300 ${
            isLarge
              ? "lg:border-l-2 lg:border-l-cyan-300/65"
              : "lg:border-l-2 lg:border-l-amber-300/55"
          }`}
        >
          <div key={tier} className={`${tierAnimClass} relative z-10`}>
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

            <div key={`${tier}-${mode}`} className={panelFlipClass}>
              {tier === "small" ? (
                mode === "send" ? (
                  <SendPanel onSwitchToLargeWithFiles={handleSwitchToLargeWithFiles} />
                ) : (
                  <ReceivePanel
                    initialCode={pendingReceiveCode}
                    onConsumeInitialCode={consumePendingReceiveCode}
                    onSwitchToLarge={handleSwitchToLarge}
                  />
                )
              ) : mode === "send" ? (
                <LargeFileSendPanel
                  initialFiles={pendingLargeFiles}
                  onConsumeInitialFiles={consumePendingLargeFiles}
                />
              ) : (
                <LargeFileReceivePanel
                  initialCode={pendingReceiveCode}
                  onConsumeInitialCode={consumePendingReceiveCode}
                  onSwitchToSmall={handleSwitchToSmall}
                />
              )}
            </div>
          </div>
        </main>
      </div>

      <DeveloperFooter />
    </div>
  );
}

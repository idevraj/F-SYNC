"use client";

import { useEffect, useState } from "react";
import { Download, Share, Smartphone, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export function PwaManager() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isIosHintAvailable, setIsIosHintAvailable] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const standalone =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) {
      setIsInstalled(true);
      return;
    }

    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    const ua = navigator.userAgent;
    const isIos = /iPhone|iPad|iPod/i.test(ua) && !("MSStream" in window);
    if (isIos) {
      setIsIosHintAvailable(true);
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setIsInstalled(true);
      setIsIosHintAvailable(false);
      setShowIosGuide(false);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setDeferredPrompt(null);
      }
      return;
    }
    if (isIosHintAvailable) {
      setShowIosGuide((prev) => !prev);
    }
  };

  if (isInstalled || (!deferredPrompt && !isIosHintAvailable)) {
    return null;
  }

  return (
    <div className="relative flex flex-col items-center gap-2">
      <button
        type="button"
        onClick={() => void handleInstallClick()}
        className="inline-flex min-h-[36px] items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3.5 py-1.5 text-[11px] font-bold tracking-wide text-white/85 backdrop-blur-md transition hover:border-amber-300/45 hover:bg-white/12 hover:text-white active:scale-[0.97]"
      >
        <Download className="h-3.5 w-3.5 text-amber-300" />
        <span>Install F-SYNC App</span>
      </button>

      {showIosGuide && (
        <div className="smooth-stage-enter flex items-center gap-2 rounded-2xl border border-white/15 bg-black/75 px-3.5 py-2 text-[11px] font-medium text-white/85 backdrop-blur-md shadow-xl">
          <Smartphone className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
          <span>
            Tap <Share className="inline h-3 w-3 mx-0.5 text-cyan-300" /> Share, then{" "}
            <strong className="text-white">Add to Home Screen</strong>
          </span>
          <button
            type="button"
            onClick={() => setShowIosGuide(false)}
            className="ml-1 rounded-md p-0.5 text-white/50 hover:text-white"
            aria-label="Dismiss install hint"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}

"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  ChevronRight,
  Download,
  EyeOff,
  Menu,
  TextCursorInput,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useInstall, useMode } from "@/components/providers";

interface AppMenuProps {
  variant: "text" | "zero";
  placement?: "inline" | "floating";
}

export function AppMenu({ variant, placement = "inline" }: AppMenuProps) {
  const { enterZeroText, enterTextMode } = useMode();
  const { available, installed, isIOS, requestInstall } = useInstall();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const zero = variant === "zero";

  useEffect(() => setMounted(true), []);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  const handleModeSwitch = () => {
    close();
    if (zero) enterTextMode();
    else enterZeroText();
  };

  const handleInstall = () => {
    close();
    void requestInstall();
  };

  const trigger = (
    <button
      type="button"
      onClick={() => setOpen((value) => !value)}
      aria-label={open ? "Close menu" : "Open menu"}
      aria-expanded={open}
      aria-haspopup="dialog"
      data-testid="app-menu-button"
      className={[
        "pointer-events-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-[14px] border text-cream transition active:scale-95",
        zero
          ? "border-cream/25 bg-ink shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
          : "border-cream/15 bg-surface",
      ].join(" ")}
    >
      {open ? (
        <X size={24} strokeWidth={2.6} aria-hidden="true" />
      ) : (
        <Menu size={24} strokeWidth={2.6} aria-hidden="true" />
      )}
    </button>
  );

  const sheet = (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[80] flex items-end justify-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label={zero ? "Menu" : "CueDose menu"}
          data-testid="app-menu-sheet"
          data-variant={variant}
        >
          <button
            type="button"
            aria-label="Close menu"
            tabIndex={-1}
            onClick={close}
            className="absolute inset-0 h-full w-full cursor-default bg-[#0A0A0B]/75"
          />
          <motion.div
            className="relative w-full max-w-md rounded-t-[34px] border-t border-cream/15 bg-surface px-5 pb-[max(1.35rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-22px_55px_rgba(0,0,0,0.5)]"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
          >
            <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-cream/20" aria-hidden="true" />

            {zero ? (
              <>
                <button
                  type="button"
                  onClick={close}
                  aria-label="Close menu"
                  data-testid="close-menu-button"
                  className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-[12px] border border-cream/10 bg-ink text-cream/75 active:scale-95"
                >
                  <X size={20} strokeWidth={2.5} aria-hidden="true" />
                </button>
                <div className="flex flex-col gap-3 pt-5">
                  <button
                    type="button"
                    onClick={handleModeSwitch}
                    aria-label="Switch to text mode"
                    data-testid="switch-to-text-button"
                    className="flex min-h-[72px] w-full items-center justify-center rounded-[16px] bg-cream text-ink transition active:scale-[0.985]"
                  >
                    <TextCursorInput size={30} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={handleInstall}
                    aria-label={installed ? "App installed" : "Add to Home Screen"}
                    data-testid="install-app-button"
                    disabled={installed}
                    className="flex min-h-[72px] w-full items-center justify-center rounded-[16px] border border-cream/15 bg-ink text-cream transition active:scale-[0.985] disabled:opacity-50"
                  >
                    {installed ? (
                      <Check size={30} strokeWidth={2.8} aria-hidden="true" />
                    ) : (
                      <Download size={30} strokeWidth={2.4} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="mb-4 flex items-center justify-between">
                  <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-cream/45">
                    Menu
                  </p>
                  <button
                    type="button"
                    onClick={close}
                    aria-label="Close menu"
                    data-testid="close-menu-button"
                    className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-cream/10 bg-ink text-cream/75 active:scale-95"
                  >
                    <X size={20} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                </div>

                <div className="flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={handleModeSwitch}
                    data-testid="mode-switch-button"
                    className="flex min-h-[72px] w-full items-center gap-4 rounded-[16px] bg-cream px-4 py-3 text-left text-ink transition active:scale-[0.985]"
                  >
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[12px] bg-ink text-cream">
                      <EyeOff size={23} strokeWidth={2.4} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="font-display block text-[16.5px] font-extrabold leading-tight tracking-[-0.01em]">
                        Switch to Zero-Text Mode
                      </span>
                      <span className="mt-0.5 block text-[12.5px] font-medium leading-snug text-ink/65">
                        Icon-only patient view. No words, no numbers.
                      </span>
                    </span>
                    <ChevronRight size={20} strokeWidth={2.6} className="shrink-0 text-ink/50" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={handleInstall}
                    aria-disabled={installed}
                    data-testid="install-app-button"
                    className={[
                      "flex min-h-[72px] w-full items-center gap-4 rounded-[16px] border border-cream/15 bg-ink px-4 py-3 text-left text-cream transition active:scale-[0.985]",
                      installed ? "opacity-70" : "",
                    ].join(" ")}
                  >
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[12px] border border-cream/10 bg-surface text-cream">
                      {installed ? (
                        <Check size={23} strokeWidth={2.8} aria-hidden="true" />
                      ) : (
                        <Download size={23} strokeWidth={2.4} aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="font-display block text-[16.5px] font-extrabold leading-tight tracking-[-0.01em]">
                        {installed ? "App installed" : "Add to Home Screen"}
                      </span>
                      <span className="mt-0.5 block text-[12.5px] font-medium leading-snug text-cream/55">
                        {installed
                          ? "CueDose is ready on your home screen."
                          : available
                            ? "Install CueDose on this phone."
                            : isIOS
                              ? "Open the icon-only Share → Add guide."
                              : "Open the visual install guide."}
                      </span>
                    </span>
                    {installed ? (
                      <Check size={20} strokeWidth={2.6} className="shrink-0 text-emerald" aria-hidden="true" />
                    ) : (
                      <ChevronRight size={20} strokeWidth={2.6} className="shrink-0 text-cream/40" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </>
            )}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );

  return (
    <>
      {placement === "floating" ? (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-50 mx-auto flex w-full max-w-md justify-start px-4 pt-[max(0.85rem,env(safe-area-inset-top))]">
          {trigger}
        </div>
      ) : (
        trigger
      )}
      {mounted ? createPortal(sheet, document.body) : null}
    </>
  );
}

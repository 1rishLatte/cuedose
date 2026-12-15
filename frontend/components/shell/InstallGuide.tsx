"use client";

import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Check, Menu, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useInstall } from "@/components/providers";

function IosShareGlyph() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <path
        d="M17 21V6M17 6l-5.5 5.5M17 6l5.5 5.5"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.5 13H8.5A2.5 2.5 0 0 0 6 15.5v10A2.5 2.5 0 0 0 8.5 28h17a2.5 2.5 0 0 0 2.5-2.5v-10a2.5 2.5 0 0 0-2.5-2.5h-3"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Icon-only install guide. It contains zero text nodes so it is safe to open from
 * the zero-text menu without breaking the DOM guardrail.
 */
export function InstallGuide() {
  const { guideOpen, guideMode, closeGuide } = useInstall();
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!guideOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeGuide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [guideOpen, closeGuide]);

  if (!mounted) return null;

  const stepOneIcon = guideMode === "ios" ? <IosShareGlyph /> : <Menu size={32} strokeWidth={2.6} />;
  const stepTwoIcon = <Plus size={34} strokeWidth={2.8} />;

  return createPortal(
    <AnimatePresence>
      {guideOpen ? (
        <motion.div
          className="fixed inset-0 z-[95] flex items-end justify-center bg-[#09090A]/85"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label="Add CueDose to your Home Screen"
          data-testid="install-guide"
          onClick={closeGuide}
        >
          <motion.div
            className="relative w-full max-w-md rounded-t-[34px] border-t border-cream/15 bg-surface px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-20px_50px_rgba(0,0,0,0.5)]"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-5 h-1.5 w-12 rounded-full bg-cream/20" aria-hidden="true" />
            <button
              type="button"
              onClick={closeGuide}
              aria-label="Close install guide"
              data-testid="close-install-guide"
              className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-[12px] border border-cream/10 bg-ink text-cream/80 active:scale-95"
            >
              <X size={20} strokeWidth={2.5} aria-hidden="true" />
            </button>

            <div className="flex items-center justify-center gap-2 py-3">
              <div className="flex h-[82px] w-[82px] flex-col items-center justify-center rounded-[24px] border border-cream/15 bg-ink text-cream">
                {stepOneIcon}
              </div>
              <ArrowRight size={20} strokeWidth={2.4} className="text-cream/35" aria-hidden="true" />
              <div className="flex h-[82px] w-[82px] flex-col items-center justify-center rounded-[24px] border border-cream/15 bg-ink text-cream">
                {stepTwoIcon}
              </div>
              <ArrowRight size={20} strokeWidth={2.4} className="text-cream/35" aria-hidden="true" />
              <div className="flex h-[82px] w-[82px] flex-col items-center justify-center rounded-[24px] bg-emerald text-ink">
                <Check size={36} strokeWidth={3} aria-hidden="true" />
              </div>
            </div>

            <div className="mt-3 flex items-center justify-center gap-1.5" aria-hidden="true">
              <span className="h-1.5 w-5 rounded-full bg-cream/70" />
              <span className="h-1.5 w-1.5 rounded-full bg-cream/25" />
              <span className="h-1.5 w-1.5 rounded-full bg-cream/25" />
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

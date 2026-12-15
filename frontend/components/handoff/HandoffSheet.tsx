"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Check, CircleAlert, Copy, Link2, Loader2, QrCode, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface HandoffSheetProps {
  open: boolean;
  loading: boolean;
  url: string | null;
  expiresAt: string | null;
  error: string | null;
  onClose: () => void;
}

/** Text-Mode sheet shown on the caregiver phone: QR + copyable patient link. */
export function HandoffSheet({ open, loading, url, expiresAt, error, onClose }: HandoffSheetProps) {
  const [mounted, setMounted] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) {
      setCopied(false);
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyLink() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = url;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
        setCopied(true);
      } catch {
        // clipboard unavailable; the full URL is visible to copy manually
      }
    }
  }

  if (!mounted) return null;

  const expiryLabel = expiresAt
    ? new Date(expiresAt).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[96] flex items-end justify-center bg-[#09090A]/85"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label="Open on the patient's phone"
          data-testid="handoff-sheet"
          onClick={onClose}
        >
          <motion.div
            className="relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[34px] border-t border-cream/15 bg-surface px-5 pb-[max(1.4rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-20px_50px_rgba(0,0,0,0.5)]"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-cream/20" aria-hidden="true" />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close hand-off sheet"
              data-testid="close-handoff-sheet"
              className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-[12px] border border-cream/10 bg-ink text-cream/75 active:scale-95"
            >
              <X size={20} strokeWidth={2.5} aria-hidden="true" />
            </button>

            <div className="flex items-center gap-3 pr-14">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-ink text-bronze">
                <QrCode size={21} strokeWidth={2.4} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="font-display text-[19px] font-extrabold leading-tight tracking-[-0.02em] text-cream">
                  Open on patient&apos;s phone
                </h2>
                <p className="mt-0.5 text-[12.5px] leading-snug text-cream/55">
                  Scan the QR with the other phone&apos;s camera — no app store needed.
                </p>
              </div>
            </div>

            {loading ? (
              <div
                className="mt-5 flex flex-col items-center justify-center gap-3 rounded-[22px] border border-cream/10 bg-ink px-4 py-10"
                data-testid="handoff-loading"
              >
                <Loader2 size={30} strokeWidth={2.4} className="cue-spin text-bronze" aria-hidden="true" />
                <p className="text-[13px] font-bold text-cream">Creating secure hand-off link…</p>
              </div>
            ) : null}

            {!loading && error ? (
              <div
                className="mt-5 flex items-start gap-3 rounded-[18px] border border-bronze/45 bg-bronze/10 px-4 py-4"
                data-testid="handoff-error"
                role="alert"
              >
                <CircleAlert size={18} strokeWidth={2.5} className="mt-0.5 shrink-0 text-bronze" aria-hidden="true" />
                <div>
                  <p className="text-[13.5px] font-extrabold text-cream">Hand-off unavailable</p>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-cream/70">{error}</p>
                </div>
              </div>
            ) : null}

            {!loading && !error && url ? (
              <>
                <div
                  className="mx-auto mt-5 w-fit rounded-[24px] bg-cream p-4 shadow-card"
                  data-testid="handoff-qr"
                >
                  <QRCodeSVG
                    value={url}
                    size={212}
                    bgColor="#F3E7CC"
                    fgColor="#18181A"
                    level="M"
                    marginSize={0}
                    title="Patient hand-off QR code"
                  />
                </div>

                <div className="mt-4 flex items-center gap-2 rounded-[14px] border border-cream/12 bg-ink p-2 pl-3">
                  <Link2 size={15} strokeWidth={2.4} className="shrink-0 text-cream/40" aria-hidden="true" />
                  <span
                    data-testid="handoff-url"
                    data-url={url}
                    className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-cream/70"
                  >
                    {url}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyLink()}
                    data-testid="copy-handoff-link"
                    className="flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-[10px] bg-cream px-3 text-[12px] font-extrabold text-ink transition active:scale-95"
                  >
                    {copied ? (
                      <Check size={14} strokeWidth={3} aria-hidden="true" />
                    ) : (
                      <Copy size={14} strokeWidth={2.5} aria-hidden="true" />
                    )}
                    {copied ? "Copied" : "Copy link"}
                  </button>
                </div>

                <p className="mt-3 text-center text-[12px] leading-relaxed text-cream/50">
                  The patient or a helper scans this on the other phone. The link is valid for 24 hours
                  {expiryLabel ? ` (until ${expiryLabel})` : ""} and opens the zero-text patient screen.
                </p>
              </>
            ) : null}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

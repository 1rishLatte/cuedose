"use client";

import { motion } from "framer-motion";
import {
  ArrowRight,
  Camera,
  Check,
  Droplet,
  LayoutGrid,
  Loader2,
  Mic,
  Play,
  QrCode,
  ShieldCheck,
  Sun,
  Sunrise,
  Moon,
  Volume2,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { BrandMark } from "@/components/BrandMark";
import { HandoffSheet } from "@/components/handoff/HandoffSheet";
import { useMode } from "@/components/providers";
import { AppMenu } from "@/components/shell/AppMenu";
import { ApiError, getCurrentPlan, seedOrReset } from "@/lib/api";
import { assetUrl } from "@/lib/assets";
import { unlockAudio } from "@/lib/audio";
import { handoffErrorMessage, useHandoff } from "@/lib/useHandoff";

const STEPS = [
  {
    number: "01",
    title: "Scan Rx",
    caption: "Photo of the handwritten prescription",
    icon: Camera,
  },
  {
    number: "02",
    title: "Bind strips",
    caption: "Match each pack with a color ring",
    icon: LayoutGrid,
  },
  {
    number: "03",
    title: "Family voice",
    caption: "Clone a loved voice in 30 seconds",
    icon: Mic,
  },
];

export default function LandingPage() {
  const [launching, setLaunching] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { enterZeroText } = useMode();
  const handoff = useHandoff();

  async function handleHandoff() {
    if (handoffBusy || launching) return;
    unlockAudio();
    setHandoffBusy(true);
    setError(null);
    try {
      let plan;
      try {
        plan = await getCurrentPlan({ allowFallback: false });
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          // Backend is connected but not seeded yet: create the demo plan first.
          plan = await seedOrReset();
        } else {
          throw err;
        }
      }
      await handoff.openHandoff(plan.prescription_id);
    } catch (err) {
      handoff.showHandoffError(handoffErrorMessage(err));
    } finally {
      setHandoffBusy(false);
    }
  }

  async function handleQuickLaunch() {
    if (launching) return;
    unlockAudio();
    setLaunching(true);
    setError(null);
    try {
      await seedOrReset();
      enterZeroText();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare the demo. Please try again.");
      setLaunching(false);
    }
  }

  return (
    <div className="text-shell flex min-h-[100dvh] flex-col bg-ink">
      <header className="px-safe pt-safe flex items-center justify-between gap-3 pb-2">
        <BrandMark />
        <AppMenu variant="text" placement="inline" />
      </header>

      <main className="flex-1 px-5 pb-8">
        <section className="pt-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-cream/12 bg-surface px-3 py-1.5 text-[10.5px] font-bold uppercase tracking-[0.15em] text-cream/70">
            <span className="h-2 w-2 rounded-full bg-bronze" aria-hidden="true" />
            Care for patients who can&apos;t read
          </div>
          <h1 className="mt-4 text-[40px] font-extrabold leading-[1.02] tracking-[-0.045em] text-cream">
            Right medicine.
            <br />
            Right time.
            <br />
            <span className="text-bronze">Shown, spoken,</span> verified.
          </h1>
          <p className="mt-4 max-w-[335px] text-[14.5px] leading-relaxed text-cream/65">
            CueDose turns a handwritten prescription into a calm, zero-text medicine routine —
            with a family voice and a camera check before every dose.
          </p>
        </section>

        <section className="mt-5" aria-label="Launch">
          <button
            type="button"
            onClick={handleQuickLaunch}
            disabled={launching}
            data-testid="quick-launch-button"
            className="group flex min-h-[62px] w-full items-center gap-3 rounded-[14px] bg-cream px-3.5 text-left text-ink shadow-[0_8px_0_0_rgba(0,0,0,0.3)] transition active:translate-y-1 active:shadow-[0_2px_0_0_rgba(0,0,0,0.3)] disabled:opacity-80"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] bg-ink text-cream">
              {launching ? (
                <Loader2 size={21} strokeWidth={2.6} className="cue-spin" aria-hidden="true" />
              ) : (
                <Play size={20} strokeWidth={2.6} fill="currentColor" aria-hidden="true" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] font-extrabold leading-tight">
                {launching ? "Preparing demo…" : "Quick Launch Demo"}
              </span>
              <span className="mt-0.5 block text-[12px] font-semibold leading-snug text-ink/60">
                {launching ? "Seeding medicines, strips and audio" : "Seeds 3 medicines · no keys needed"}
              </span>
            </span>
            <ArrowRight size={22} strokeWidth={2.6} className="shrink-0 text-ink/60" aria-hidden="true" />
          </button>

          <Link
            href="/setup"
            data-testid="setup-link"
            className="mt-3 flex min-h-[54px] w-full items-center justify-between gap-3 rounded-[14px] border border-cream/15 bg-surface px-4 text-[14.5px] font-bold text-cream transition active:scale-[0.99]"
          >
            <span className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-ink text-bronze">
                <ShieldCheck size={17} strokeWidth={2.4} aria-hidden="true" />
              </span>
              Set up for my family
            </span>
            <ArrowRight size={18} strokeWidth={2.4} className="text-cream/45" aria-hidden="true" />
          </Link>

          <button
            type="button"
            onClick={() => void handleHandoff()}
            disabled={handoffBusy || launching}
            data-testid="landing-handoff-button"
            className="mx-auto mt-1.5 flex min-h-[46px] items-center justify-center gap-2 rounded-[12px] px-4 text-[13px] font-extrabold text-bronze transition active:scale-95 disabled:opacity-50"
          >
            {handoffBusy ? (
              <Loader2 size={16} strokeWidth={2.5} className="cue-spin" aria-hidden="true" />
            ) : (
              <QrCode size={16} strokeWidth={2.4} aria-hidden="true" />
            )}
            {handoffBusy ? "Preparing hand-off…" : "Open on patient's phone"}
          </button>

          {error ? (
            <p
              role="alert"
              className="mt-3 rounded-2xl border border-bronze/45 bg-bronze/10 px-4 py-3 text-[13px] font-semibold text-cream"
            >
              {error}
            </p>
          ) : null}
        </section>

        <motion.section
          aria-label="CueDose preview"
          className="relative mt-6 overflow-hidden rounded-[32px] bg-cream p-4 text-ink shadow-card"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", damping: 24, stiffness: 220, delay: 0.08 }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-ink px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-[0.16em] text-cream">
              <Droplet size={12} fill="#D9A066" className="text-bronze" aria-hidden="true" />
              Morning · 1 tablet
            </span>
            <div className="flex items-center gap-1.5" aria-hidden="true">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-bronze text-ink">
                <Sunrise size={16} strokeWidth={2.5} />
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-ink/10 text-ink/35">
                <Sun size={16} strokeWidth={2.5} />
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-ink/10 text-ink/35">
                <Moon size={16} strokeWidth={2.5} />
              </span>
            </div>
          </div>

          <div className="mt-3 rounded-[22px] bg-emerald p-2">
            <img
              src={assetUrl("/demo/strips/telma_40.png")}
              alt="Blister strip of tablets inside an emerald ring"
              className="aspect-[3/2] w-full rounded-[16px] object-cover"
            />
          </div>

          <div className="mt-3 flex items-center justify-between gap-3 rounded-[20px] bg-ink px-4 py-3 text-cream">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-surface text-cream">
                <Volume2 size={17} strokeWidth={2.4} aria-hidden="true" />
              </span>
              <div className="flex h-6 items-end gap-[3px]" aria-hidden="true">
                {[10, 20, 14, 24, 16, 9, 18].map((height, index) => (
                  <span
                    key={index}
                    className="w-[3px] rounded-full bg-bronze"
                    style={{ height: `${height}px` }}
                  />
                ))}
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cream/15 px-2.5 py-1 text-[11px] font-bold text-cream/70">
              <Check size={12} strokeWidth={3} className="text-emerald" aria-hidden="true" />
              Before food
            </span>
          </div>
        </motion.section>

        <section className="mt-7" aria-label="How it works">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[13px] font-extrabold uppercase tracking-[0.16em] text-cream/50">
              Three calm steps
            </h2>
            <span className="text-[11px] font-bold text-cream/35">Caregiver sets up once</span>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            {STEPS.map((step) => {
              const Icon = step.icon;
              return (
                <div
                  key={step.number}
                  className="rounded-[22px] border border-cream/10 bg-surface p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="flex h-9 w-9 items-center justify-center rounded-[12px] bg-ink text-cream">
                      <Icon size={18} strokeWidth={2.4} aria-hidden="true" />
                    </span>
                    <span className="font-display text-[12px] font-extrabold tracking-[-0.01em] text-bronze">
                      {step.number}
                    </span>
                  </div>
                  <p className="font-display mt-3 text-[14.5px] font-extrabold leading-tight tracking-[-0.015em] text-cream">
                    {step.title}
                  </p>
                  <p className="mt-1 text-[11px] leading-snug text-cream/50">{step.caption}</p>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="px-safe pb-safe border-t border-cream/10 pt-4">
        <p className="text-center text-[11px] leading-relaxed text-cream/35">
          Built for low-literacy care. Demo only — not a substitute for medical advice.
        </p>
      </footer>

      <HandoffSheet
        open={handoff.open}
        loading={handoff.loading}
        url={handoff.url}
        expiresAt={handoff.expiresAt}
        error={handoff.error}
        onClose={handoff.closeHandoff}
      />
    </div>
  );
}

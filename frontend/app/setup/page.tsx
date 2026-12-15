"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  EyeOff,
  Info,
  Loader2,
  QrCode,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BrandMark } from "@/components/BrandMark";
import { HandoffSheet } from "@/components/handoff/HandoffSheet";
import { useMode } from "@/components/providers";
import { AppMenu } from "@/components/shell/AppMenu";
import { StepRx } from "@/components/setup/StepRx";
import { StepStrips } from "@/components/setup/StepStrips";
import { StepVoice } from "@/components/setup/StepVoice";
import type { SetupMed } from "@/components/setup/types";
import {
  activatePlan,
  ApiError,
  cloneVoice,
  patchMedication,
  seedOrReset,
} from "@/lib/api";
import { getApiBaseUrl } from "@/lib/assets";
import { unlockAudio } from "@/lib/audio";
import {
  CHIME_ORDER,
  RING_ORDER,
  scheduleTotal,
} from "@/lib/demoData";
import { handoffErrorMessage, useHandoff } from "@/lib/useHandoff";
import type {
  DataSource,
  DoseSlot,
  RxParseResult,
  VoiceCloneResult,
  VoiceLanguage,
} from "@/lib/types";

type StepNumber = 1 | 2 | 3;

const STEP_META: { number: StepNumber; label: string }[] = [
  { number: 1, label: "Prescription" },
  { number: 2, label: "Strips" },
  { number: 3, label: "Voice" },
];

interface ToastState {
  message: string;
  tone: "info" | "error";
}

export default function SetupPage() {
  const { enterZeroText } = useMode();
  const [step, setStep] = useState<StepNumber>(1);
  const [rx, setRx] = useState<RxParseResult | null>(null);
  const [meds, setMeds] = useState<SetupMed[]>([]);
  const [source, setSource] = useState<DataSource>("local");
  const [busyMedId, setBusyMedId] = useState<string | null>(null);
  const [language, setLanguage] = useState<VoiceLanguage>("en");
  const [voice, setVoice] = useState<VoiceCloneResult | null>(null);
  const [voiceDirty, setVoiceDirty] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | null>(null);
  const handoff = useHandoff();

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const showToast = useCallback((message: string, tone: "info" | "error" = "info") => {
    setToast({ message, tone });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4600);
  }, []);

  const goToStep = useCallback((next: StepNumber) => {
    setStep(next);
    setToast(null);
    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  function handleParsed(result: RxParseResult, parsedSource: DataSource) {
    setRx(result);
    setSource(parsedSource);
    setMeds(
      result.medications.map((med, index) => ({
        ...med,
        schedule: { ...med.schedule },
        ring_color: RING_ORDER[index % RING_ORDER.length],
        chime_id: CHIME_ORDER[index % CHIME_ORDER.length],
        strip_url: null,
      })),
    );
    setVoice(null);
    setVoiceDirty(false);
    setLanguage("en");
    setToast(null);
  }

  function handleResetRx() {
    setRx(null);
    setMeds([]);
    setVoice(null);
    setVoiceDirty(false);
    setLanguage("en");
    setBusyMedId(null);
  }

  async function handleToggleSlot(med: SetupMed, slot: DoseSlot) {
    if (busyMedId) return;
    const currentValue = med.schedule[slot];
    const turnOnValue = med.dose_per_intake > 0 ? med.dose_per_intake : 1;
    const nextSchedule = {
      ...med.schedule,
      [slot]: currentValue > 0 ? 0 : turnOnValue,
    };
    const previous = meds;
    setBusyMedId(med.id);
    setMeds((prev) =>
      prev.map((item) =>
        item.id === med.id ? { ...item, schedule: nextSchedule } : item,
      ),
    );
    try {
      const updated = await patchMedication(med.id, nextSchedule, source);
      setMeds((prev) =>
        prev.map((item) =>
          item.id === med.id
            ? {
                ...item,
                ...updated,
                ring_color: item.ring_color,
                chime_id: item.chime_id,
                strip_url: item.strip_url,
              }
            : item,
        ),
      );
      if (voice) setVoiceDirty(true);
    } catch (err) {
      setMeds(previous);
      showToast(
        err instanceof Error ? err.message : "Could not save that schedule change.",
        "error",
      );
    } finally {
      setBusyMedId(null);
    }
  }

  function handleBound(medId: string, update: Partial<SetupMed>) {
    setMeds((prev) =>
      prev.map((item) => (item.id === medId ? { ...item, ...update } : item)),
    );
  }

  function handleLanguageChange(lang: VoiceLanguage) {
    if (lang === language) return;
    setLanguage(lang);
    if (voice) setVoiceDirty(true);
  }

  function handleVoiceChange(result: VoiceCloneResult) {
    setVoice(result);
    setLanguage(result.language);
    setVoiceDirty(false);
    setToast(null);
  }

  function handlePublishError(err: unknown) {
    const apiError = err instanceof ApiError ? err : null;
    if (apiError?.code === "strip_not_bound") goToStep(2);
    else if (apiError?.code === "unresolved_medications") goToStep(1);
    showToast(
      err instanceof Error ? err.message : "Could not launch the patient view yet.",
      "error",
    );
  }

  /** Validate the draft, refresh audio if needed and atomically publish. Returns the published id. */
  async function prepareDraftForPublish(): Promise<string | null> {
    if (!rx) return null;
    const missing = meds.filter((med) => !med.strip_url);
    if (missing.length) {
      goToStep(2);
      showToast("Bind every strip before launching the patient view.", "error");
      return null;
    }
    const unresolved = meds.filter(
      (med) => med.needs_review || scheduleTotal(med.schedule) <= 0,
    );
    if (unresolved.length) {
      goToStep(1);
      showToast("Turn on at least one time slot for every highlighted medicine.", "error");
      return null;
    }
    if (!voice || voiceDirty || voice.language !== language) {
      const refreshed = await cloneVoice(rx.prescription_id, language, {
        useSample: false,
        source,
      });
      setVoice(refreshed);
      setVoiceDirty(false);
    }
    await activatePlan(rx.prescription_id, source);
    return rx.prescription_id;
  }

  async function handleLaunch() {
    if (launching || handoffBusy) return;
    unlockAudio();
    setLaunching(true);
    try {
      // No draft yet: 1-tap Quick Launch seeds the deterministic demo and jumps straight in.
      if (!rx) {
        await seedOrReset();
        enterZeroText();
        return;
      }
      const prescriptionId = await prepareDraftForPublish();
      if (!prescriptionId) {
        setLaunching(false);
        return;
      }
      enterZeroText();
    } catch (err) {
      handlePublishError(err);
      setLaunching(false);
    }
  }

  async function handleHandoffClick() {
    if (launching || handoffBusy) return;
    unlockAudio();
    setHandoffBusy(true);
    try {
      let prescriptionId: string;
      if (!rx) {
        if (!getApiBaseUrl()) {
          throw new ApiError(
            "backend_required",
            "Phone hand-off needs the CueDose backend. Connect it and try again.",
            503,
          );
        }
        const plan = await seedOrReset();
        prescriptionId = plan.prescription_id;
      } else {
        const published = await prepareDraftForPublish();
        if (!published) return;
        prescriptionId = published;
      }
      await handoff.openHandoff(prescriptionId);
    } catch (err) {
      handoff.showHandoffError(handoffErrorMessage(err));
    } finally {
      setHandoffBusy(false);
    }
  }

  const allBound = meds.length > 0 && meds.every((med) => Boolean(med.strip_url));

  return (
    <div className="text-shell flex min-h-[100dvh] flex-col bg-ink">
      <header className="px-safe pt-safe flex items-center justify-between gap-3 pb-2">
        <BrandMark />
        <AppMenu variant="text" placement="inline" />
      </header>

      <main className="flex-1 px-5 pb-[calc(8.75rem+env(safe-area-inset-bottom))]">
        <section className="pt-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-cream/12 bg-surface px-3 py-1.5 text-[10.5px] font-bold uppercase tracking-[0.15em] text-cream/70">
            <span className="h-2 w-2 rounded-full bg-bronze" aria-hidden="true" />
            Caregiver setup
          </div>
          {step === 1 ? (
            <>
              <h1 className="mt-3 text-[28px] font-extrabold leading-[1.08] tracking-[-0.035em] text-cream">
                Three calm steps to a safer medicine routine.
              </h1>
              <p className="mt-2.5 text-[13px] leading-relaxed text-cream/55">
                Works without API keys. Add Gemini, Adaption or ElevenLabs later in{" "}
                <span className="font-mono text-[12px] text-cream/70">backend/.env</span> — every
                fallback is shown honestly.
              </p>
            </>
          ) : (
            <h1 className="sr-only">Caregiver setup</h1>
          )}
        </section>

        <nav
          aria-label="Setup progress"
          data-testid="step-progress"
          className="mt-4 rounded-[24px] border border-cream/10 bg-surface px-4 py-3.5"
        >
          <ol className="flex items-start">
            {STEP_META.map((item, index) => {
              const done = step > item.number;
              const active = step === item.number;
              return (
                <li key={item.number} className="flex flex-1 flex-col items-center">
                  <div className="flex w-full items-center">
                    <span
                      className={[
                        "font-display mx-auto flex h-9 w-9 items-center justify-center rounded-full border text-[13px] font-extrabold transition",
                        done
                          ? "border-emerald bg-emerald text-ink"
                          : active
                            ? "border-cream bg-cream text-ink"
                            : "border-cream/15 bg-ink text-cream/40",
                      ].join(" ")}
                      data-testid={`step-dot-${item.number}`}
                      aria-current={active ? "step" : undefined}
                    >
                      {done ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : item.number}
                    </span>
                    {index < STEP_META.length - 1 ? (
                      <span
                        aria-hidden="true"
                        className={[
                          "-mx-4 h-[2px] flex-1 rounded-full",
                          step > item.number ? "bg-emerald" : "bg-cream/10",
                        ].join(" ")}
                      />
                    ) : null}
                  </div>
                  <span
                    className={[
                      "mt-2 text-center text-[10.5px] font-extrabold uppercase tracking-[0.08em]",
                      active ? "text-cream" : done ? "text-emerald/80" : "text-cream/35",
                    ].join(" ")}
                  >
                    {item.label}
                  </span>
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="mt-4">
          {step === 1 ? (
            <StepRx
              rx={rx}
              meds={meds}
              busyMedId={busyMedId}
              onParsed={handleParsed}
              onReset={handleResetRx}
              onToggleSlot={(med, slot) => void handleToggleSlot(med, slot)}
              onContinue={() => goToStep(2)}
            />
          ) : null}

          {step === 2 && rx ? (
            <StepStrips
              meds={meds}
              source={source}
              onBound={handleBound}
              onBack={() => goToStep(1)}
              onContinue={() => goToStep(3)}
            />
          ) : null}

          {step === 3 && rx ? (
            <>
              <StepVoice
                prescriptionId={rx.prescription_id}
                language={language}
                voice={voice}
                voiceDirty={voiceDirty}
                source={source}
                onLanguageChange={handleLanguageChange}
                onVoiceChange={handleVoiceChange}
                onBack={() => goToStep(2)}
              />
              <div className="mt-3 rounded-[24px] border border-cream/10 bg-surface p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-ink text-bronze">
                    <QrCode size={19} strokeWidth={2.4} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="font-display text-[16px] font-extrabold leading-tight tracking-[-0.015em] text-cream">
                      Open on the patient&apos;s phone
                    </h2>
                    <p className="mt-0.5 text-[12px] leading-snug text-cream/55">
                      Publish and show a QR code for another phone — no app store needed.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleHandoffClick()}
                  disabled={handoffBusy || launching}
                  data-testid="setup-handoff-button"
                  className="mt-3 flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[14px] border border-cream/15 bg-ink px-4 text-[14px] font-extrabold text-cream transition active:scale-[0.98] disabled:opacity-50"
                >
                  {handoffBusy ? (
                    <Loader2 size={18} strokeWidth={2.5} className="cue-spin" aria-hidden="true" />
                  ) : (
                    <QrCode size={18} strokeWidth={2.4} aria-hidden="true" />
                  )}
                  {handoffBusy ? "Preparing hand-off…" : "Show hand-off QR"}
                </button>
              </div>
            </>
          ) : null}
        </div>

        <div className="mt-4 flex items-center justify-center gap-2 text-center">
          <Info size={13} strokeWidth={2.4} className="shrink-0 text-cream/30" aria-hidden="true" />
          <p className="text-[11.5px] leading-relaxed text-cream/35">
            {rx
              ? allBound
                ? "Strips are bound. Launching publishes this draft atomically to the patient screen."
                : "Your draft stays private until you tap Launch Patient View."
              : "Tap Launch Patient View now to open the seeded demo instantly."}
          </p>
        </div>
      </main>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 mx-auto w-full max-w-md">
        <div className="pointer-events-auto border-t border-cream/10 bg-ink/95 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-16px_36px_rgba(0,0,0,0.4)]">
          <button
            type="button"
            onClick={() => void handleLaunch()}
            disabled={launching}
            data-testid="launch-patient-button"
            className="flex min-h-[60px] w-full items-center justify-between gap-3 rounded-[14px] bg-cream px-3.5 text-ink shadow-[0_7px_0_0_rgba(0,0,0,0.3)] transition active:translate-y-1 active:shadow-[0_2px_0_0_rgba(0,0,0,0.3)] disabled:translate-y-0 disabled:opacity-80 disabled:shadow-none"
          >
            <span className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] bg-ink text-cream">
                {launching ? (
                  <Loader2 size={21} strokeWidth={2.6} className="cue-spin" aria-hidden="true" />
                ) : (
                  <EyeOff size={21} strokeWidth={2.5} aria-hidden="true" />
                )}
              </span>
              <span className="text-left">
                <span className="block text-[16.5px] font-extrabold leading-tight">
                  {launching ? "Preparing patient view…" : "Launch Patient View"}
                </span>
                <span className="mt-0.5 block text-[11.5px] font-semibold text-ink/55">
                  {rx ? "Zero-text mode · no words on screen" : "Opens the zero-text demo"}
                </span>
              </span>
            </span>
            {launching ? (
              <Loader2 size={20} strokeWidth={2.6} className="cue-spin shrink-0 text-ink/50" aria-hidden="true" />
            ) : (
              <ArrowRight size={21} strokeWidth={2.6} className="shrink-0 text-ink/60" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {toast ? (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            data-testid="setup-toast"
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed inset-x-0 bottom-[calc(6.6rem+env(safe-area-inset-bottom))] z-[70] mx-auto w-full max-w-md px-5"
          >
            <div
              className={[
                "flex items-start gap-2.5 rounded-[14px] border px-4 py-3 text-[13px] font-bold leading-snug shadow-card",
                toast.tone === "error"
                  ? "border-bronze/50 bg-bronze text-ink"
                  : "border-cream/20 bg-cream text-ink",
              ].join(" ")}
            >
              <Info size={17} strokeWidth={2.6} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{toast.message}</span>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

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

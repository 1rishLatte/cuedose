"use client";

import { motion } from "framer-motion";
import {
  Camera,
  CircleAlert,
  Coffee,
  Ear,
  Moon,
  QrCode,
  Soup,
  Sun,
  Sunrise,
  Utensils,
  UtensilsCrossed,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { AppMenu } from "@/components/shell/AppMenu";
import { DiurnalSelector } from "@/components/patient/DiurnalSelector";
import { DoseDroplets } from "@/components/patient/DoseDroplets";
import { StripRing } from "@/components/patient/StripRing";
import { ZeroTextLoading } from "@/components/patient/ZeroTextLoading";
import { getCurrentPlan } from "@/lib/api";
import { resolveMediaUrl } from "@/lib/assets";
import { playChime, playVoice, stopVoice, unlockAudio, type ChimeKind } from "@/lib/audio";
import {
  buildDemoPlan,
  getCurrentSlot,
  isDoseSlot,
  MEAL_LABELS,
} from "@/lib/demoData";
import type { DoseSlot, MealTiming, Plan } from "@/lib/types";

const MEAL_ICONS: Record<MealTiming, typeof Utensils> = {
  before_food: Utensils,
  with_food: UtensilsCrossed,
  after_food: Coffee,
  anytime: Soup,
};

const SLOT_ICONS: Record<DoseSlot, typeof Sunrise> = {
  morning: Sunrise,
  noon: Sun,
  night: Moon,
};

function toChimeKind(value: string): ChimeKind {
  if (value === "bright-chime" || value === "deep-gong") return value;
  return "soft-bell";
}

export default function PatientPage() {
  return (
    <Suspense fallback={<ZeroTextLoading />}>
      <PatientDoseScreen />
    </Suspense>
  );
}

function PatientDoseScreen() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const handoffToken = searchParams.get("handoff");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [slot, setSlot] = useState<DoseSlot | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    getCurrentPlan(handoffToken ? { handoffToken } : undefined)
      .then((loaded) => {
        if (!cancelled) setPlan(loaded);
      })
      .catch(() => {
        if (cancelled) return;
        if (handoffToken) {
          // A hand-off link must never silently show a different (demo) plan.
          setLoadError(true);
        } else {
          setPlan(buildDemoPlan("en"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [handoffToken, retryTick]);

  useEffect(() => {
    const querySlot = searchParams.get("slot");
    setSlot(isDoseSlot(querySlot) ? querySlot : getCurrentSlot());
  }, [searchParams]);

  useEffect(() => {
    stopVoice();
    setPlaying(false);
    setFocusIndex(0);
    return () => stopVoice();
  }, [slot, plan?.prescription_id]);

  const slotMeds = useMemo(() => {
    if (!plan || !slot) return [];
    return plan.medications.filter((med) => med.schedule[slot] > 0);
  }, [plan, slot]);

  const safeIndex = Math.min(focusIndex, Math.max(0, slotMeds.length - 1));
  const focused = slotMeds[safeIndex] ?? null;

  const handleReplay = useCallback(() => {
    if (!plan || !slot || !focused) return;
    unlockAudio();
    if (playing) {
      stopVoice();
      setPlaying(false);
      return;
    }
    setPlaying(true);
    playVoice(plan.audio_urls[slot], {
      onEnd: () => setPlaying(false),
      onError: () => {
        setPlaying(false);
        playChime(toChimeKind(focused.chime_id));
      },
    });
  }, [focused, plan, playing, slot]);

  const openCamera = useCallback(() => {
    if (!focused || !slot) return;
    unlockAudio();
    stopVoice();
    setPlaying(false);
    router.push(`/patient/verify?med=${encodeURIComponent(focused.id)}&slot=${slot}`);
  }, [focused, router, slot]);

  if (loadError) {
    return (
      <HandoffErrorState
        onRetry={() => {
          setLoadError(false);
          setRetryTick((tick) => tick + 1);
        }}
      />
    );
  }

  if (!plan || !slot) {
    return <ZeroTextLoading />;
  }

  const MealIcon = focused ? MEAL_ICONS[focused.meal_timing] || Utensils : Utensils;
  const SlotIcon = SLOT_ICONS[slot];

  return (
    <main
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-ink text-cream"
      data-testid="patient-screen"
      data-slot={slot}
    >
      <AppMenu variant="zero" placement="floating" />

      <header className="grid shrink-0 grid-cols-[3.5rem_minmax(0,1fr)_3.5rem] items-center px-4 pt-[max(1.9rem,calc(env(safe-area-inset-top)+0.9rem))] [@media(max-height:700px)]:pt-[max(0.95rem,env(safe-area-inset-top))]">
        <span aria-hidden="true" />
        <DiurnalSelector
          value={slot}
          onChange={(next) => {
            setSlot(next);
          }}
        />
        <span aria-hidden="true" />
      </header>

      <section className="flex min-h-0 flex-1 flex-col px-4 pb-[calc(9.5rem+env(safe-area-inset-bottom))] pt-5 [@media(max-height:700px)]:pb-[calc(8.25rem+env(safe-area-inset-bottom))] [@media(max-height:700px)]:pt-3">
        {focused ? (
            <motion.div
              key={`${slot}-${focused.id}`}
              className="flex min-h-0 flex-col"
              initial={{ opacity: 0.55, y: 12, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ type: "spring", damping: 26, stiffness: 290 }}
            >
              <article
                className="flex min-h-0 flex-col rounded-[34px] bg-cream p-4 text-ink shadow-card [@media(max-height:700px)]:p-3"
                data-testid="dose-card"
                data-med-id={focused.id}
                data-count={focused.schedule[slot]}
              >
                {/* The ring keeps its 3:2 shape when there is room and shrinks cleanly on short phones. */}
                <StripRing
                  fluid
                  src={focused.strip_url}
                  ringColor={focused.ring_color}
                  className="aspect-[3/2] min-h-0 shrink overflow-hidden rounded-[28px] p-2 [@media(max-height:700px)]:p-1.5"
                />

                <div className="mt-4 flex shrink-0 items-center justify-between gap-2 px-1 pb-1 [@media(max-height:700px)]:mt-2 [@media(max-height:700px)]:h-[54px] [@media(max-height:700px)]:pb-0.5">
                  <span
                    role="img"
                    aria-label={MEAL_LABELS[focused.meal_timing]}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-ink text-cream [@media(max-height:700px)]:h-11 [@media(max-height:700px)]:w-11"
                  >
                    <MealIcon size={21} strokeWidth={2.3} aria-hidden="true" />
                  </span>

                  <div
                    className="flex flex-1 origin-center items-center justify-center [@media(max-height:700px)]:scale-[0.78]"
                    data-testid="dose-droplet-zone"
                  >
                    <DoseDroplets count={focused.schedule[slot]} size={64} />
                  </div>

                  <span className="h-12 w-12 shrink-0 [@media(max-height:700px)]:h-11 [@media(max-height:700px)]:w-11" aria-hidden="true" />
                </div>
              </article>

              {slotMeds.length > 1 ? (
                <div
                  className="mt-4 flex shrink-0 items-center justify-center gap-3 [@media(max-height:700px)]:mt-2"
                  role="tablist"
                  aria-label="Medicines for this time"
                >
                  {slotMeds.map((med, index) => {
                    const selected = index === safeIndex;
                    return (
                      <button
                        key={med.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        aria-label={`Medicine ${index + 1}`}
                        data-testid={`med-selector-${index}`}
                        onClick={() => {
                          stopVoice();
                          setPlaying(false);
                          setFocusIndex(index);
                        }}
                        className={[
                          "h-16 w-16 overflow-hidden rounded-[14px] p-[3px] transition active:scale-95 [@media(max-height:700px)]:h-14 [@media(max-height:700px)]:w-14",
                          selected ? "opacity-100" : "opacity-40",
                        ].join(" ")}
                        style={{ backgroundColor: med.ring_color || "#F3E7CC" }}
                      >
                        {med.strip_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={resolveMediaUrl(med.strip_url)}
                            alt=""
                            className="h-full w-full rounded-[10px] bg-ink object-cover"
                          />
                        ) : (
                          <span className="block h-full w-full rounded-[10px] bg-ink" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </motion.div>
          ) : (
            <motion.div
              key={`empty-${slot}`}
              className="flex min-h-0 flex-col"
              initial={{ opacity: 0.55, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", damping: 26, stiffness: 280 }}
            >
              <article
                className="flex min-h-[clamp(9rem,calc(100dvh-23.5rem),334px)] flex-col items-center justify-center gap-5 rounded-[34px] border border-cream/10 bg-surface p-8 [@media(max-height:700px)]:min-h-[clamp(8rem,calc(100dvh-19.5rem),334px)] [@media(max-height:700px)]:p-5"
                data-testid="empty-slot-card"
              >
                <span className="relative flex h-24 w-24 items-center justify-center rounded-full bg-cream text-ink">
                  <SlotIcon size={42} strokeWidth={2.2} aria-hidden="true" />
                  <span className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full border-[3px] border-surface bg-emerald text-ink" aria-hidden="true">
                    <span className="block h-2.5 w-2.5 rounded-full bg-ink" />
                  </span>
                </span>
                <div className="flex items-center gap-2" aria-hidden="true">
                  <span className="h-2 w-2 rounded-full bg-cream/30" />
                  <span className="h-2 w-2 rounded-full bg-cream/60" />
                  <span className="h-2 w-2 rounded-full bg-cream/30" />
                </div>
              </article>
            </motion.div>
          )}

        <div className="flex flex-1 flex-col items-center justify-end pt-6 [@media(max-height:700px)]:pt-3">
          <button
            type="button"
            onClick={handleReplay}
            data-testid="voice-replay-button"
            aria-label={playing ? "Stop voice instructions" : "Play medicine voice instructions"}
            aria-pressed={playing}
            className={[
              "relative flex h-[78px] w-[78px] items-center justify-center rounded-full border bg-surface text-cream transition active:scale-95 [@media(max-height:700px)]:h-[68px] [@media(max-height:700px)]:w-[68px]",
              playing ? "border-bronze" : "border-cream/15",
            ].join(" ")}
          >
            <span
              aria-hidden="true"
              className={[
                "cue-pulse-ring absolute -inset-2 rounded-full border-2",
                playing ? "border-bronze/70" : "border-cream/20",
              ].join(" ")}
            />
            <Ear size={33} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>
      </section>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 mx-auto flex w-full max-w-md justify-center pb-[max(1.35rem,env(safe-area-inset-bottom))] [@media(max-height:700px)]:pb-[max(0.9rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={openCamera}
          disabled={!focused}
          data-testid="open-camera-button"
          aria-label="Verify medicine strip with camera"
          className="pointer-events-auto relative flex h-[96px] w-[96px] items-center justify-center rounded-full border-[5px] border-surface bg-cream text-ink shadow-[0_12px_30px_rgba(0,0,0,0.55)] transition active:scale-95 disabled:opacity-35 [@media(max-height:700px)]:h-[84px] [@media(max-height:700px)]:w-[84px]"
        >
          <span
            aria-hidden="true"
            className="absolute -inset-[14px] -z-10 rounded-full border border-cream/15"
          />
          <Camera size={40} strokeWidth={2.3} aria-hidden="true" />
        </button>
      </div>
    </main>
  );
}

/** Icon-only zero-text state shown when a caregiver hand-off link is invalid or expired. */
function HandoffErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <main
      className="relative flex min-h-[100dvh] flex-col items-center justify-center bg-ink text-cream"
      data-testid="patient-handoff-error"
    >
      <AppMenu variant="zero" placement="floating" />
      <button
        type="button"
        onClick={onRetry}
        data-testid="handoff-retry-button"
        aria-label="Care link unavailable. Tap to retry."
        className="relative flex h-36 w-36 items-center justify-center rounded-full border border-cream/10 bg-surface text-cream transition active:scale-95"
      >
        <span
          aria-hidden="true"
          className="cue-pulse-ring absolute -inset-3 rounded-full border-2 border-bronze/55"
        />
        <QrCode size={54} strokeWidth={2} aria-hidden="true" />
        <span
          aria-hidden="true"
          className="absolute -bottom-1 -right-1 flex h-11 w-11 items-center justify-center rounded-full border-[4px] border-ink bg-bronze text-ink"
        >
          <CircleAlert size={22} strokeWidth={2.6} />
        </span>
      </button>
      <div className="mt-7 flex items-center gap-2" aria-hidden="true">
        <span className="h-2 w-2 rounded-full bg-bronze/70" />
        <span className="h-2 w-2 rounded-full bg-cream/25" />
        <span className="h-2 w-2 rounded-full bg-cream/25" />
      </div>
    </main>
  );
}

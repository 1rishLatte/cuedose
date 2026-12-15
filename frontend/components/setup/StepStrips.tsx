"use client";

import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Camera,
  Check,
  Loader2,
  Music,
} from "lucide-react";
import { useRef, useState } from "react";
import { bindStrip } from "@/lib/api";
import { resolveMediaUrl } from "@/lib/assets";
import { playChime, unlockAudio, type ChimeKind } from "@/lib/audio";
import { CHIMES, RING_PALETTE } from "@/lib/demoData";
import type { DataSource } from "@/lib/types";
import type { SetupMed } from "./types";

interface StepStripsProps {
  meds: SetupMed[];
  source: DataSource;
  onBound: (medId: string, update: Partial<SetupMed>) => void;
  onBack: () => void;
  onContinue: () => void;
}

type ChimeId = (typeof CHIMES)[number]["id"];

interface BindingState {
  ring: string;
  chime: ChimeId;
  file: File | null;
  preview: string | null;
  busy: boolean;
  error: string | null;
}

function toChimeId(value: string): ChimeId {
  const found = CHIMES.find((chime) => chime.id === value);
  return found ? found.id : "soft-bell";
}

export function StepStrips({ meds, source, onBound, onBack, onContinue }: StepStripsProps) {
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [bindings, setBindings] = useState<Record<string, BindingState>>(() => {
    const initial: Record<string, BindingState> = {};
    for (const med of meds) {
      initial[med.id] = {
        ring: med.ring_color || RING_PALETTE[0].value,
        chime: toChimeId(med.chime_id),
        file: null,
        preview: null,
        busy: false,
        error: null,
      };
    }
    return initial;
  });

  function updateBinding(medId: string, patch: Partial<BindingState>) {
    setBindings((prev) => {
      const current = prev[medId];
      if (!current) return prev;
      return { ...prev, [medId]: { ...current, ...patch } };
    });
  }

  function handleFile(medId: string, event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const preview = URL.createObjectURL(file);
    setBindings((prev) => {
      const current = prev[medId];
      if (!current) return prev;
      if (current.preview) URL.revokeObjectURL(current.preview);
      return { ...prev, [medId]: { ...current, file, preview, error: null } };
    });
  }

  function chooseRing(medId: string, value: string) {
    updateBinding(medId, { ring: value, error: null });
  }

  function previewChime(medId: string, chime: ChimeId) {
    unlockAudio();
    playChime(chime as ChimeKind);
    updateBinding(medId, { chime, error: null });
  }

  async function handleBind(med: SetupMed, index: number) {
    const binding = bindings[med.id];
    if (!binding || binding.busy) return;
    let file = binding.file;
    if (!file) {
      if (!med.strip_url) {
        updateBinding(med.id, { error: "Take or choose a strip photo first." });
        return;
      }
      try {
        const response = await fetch(resolveMediaUrl(med.strip_url));
        if (!response.ok) throw new Error("fetch failed");
        const blob = await response.blob();
        file = new File([blob], `strip-${index + 1}.jpg`, { type: blob.type || "image/jpeg" });
      } catch {
        updateBinding(med.id, { error: "Could not reload the bound photo. Take a new photo." });
        return;
      }
    }
    updateBinding(med.id, { busy: true, error: null });
    try {
      const result = await bindStrip(med.id, file, binding.ring, binding.chime, source);
      // Keep the local object URL visible after binding so the UI reacts instantly even
      // while a serverless backend is persisting media to Blob storage.
      updateBinding(med.id, {
        busy: false,
        file: null,
        preview: binding.preview,
        ring: result.ring_color,
        chime: toChimeId(result.chime_id),
        error: null,
      });
      onBound(med.id, {
        strip_url: result.strip_url,
        ring_color: result.ring_color,
        chime_id: result.chime_id,
      });
    } catch (err) {
      updateBinding(med.id, {
        busy: false,
        error: err instanceof Error ? err.message : "Could not bind that strip photo.",
      });
    }
  }

  const boundCount = meds.filter((med) => Boolean(med.strip_url)).length;
  const allBound = boundCount === meds.length && meds.length > 0;

  return (
    <section
      className="rounded-[30px] border border-cream/10 bg-surface p-4"
      aria-label="Step 2: bind blister strips"
      data-testid="strips-step"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[17px] bg-ink text-cream">
          <Camera size={22} strokeWidth={2.4} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[19px] font-extrabold leading-tight tracking-[-0.02em] text-cream">
              Bind each strip
            </h2>
            <span
              data-testid="strips-progress"
              className="shrink-0 rounded-full border border-cream/12 bg-ink px-2.5 py-1 text-[11px] font-extrabold text-cream/70"
            >
              {boundCount}/{meds.length} bound
            </span>
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-cream/55">
            Snap each blister pack. Pick a ring color and chime the patient can recognise without
            reading.
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-4">
        {meds.map((med, index) => {
          const binding = bindings[med.id];
          if (!binding) return null;
          const bound = Boolean(med.strip_url);
          const ringChanged = binding.ring.toUpperCase() !== med.ring_color.toUpperCase();
          const chimeChanged = binding.chime !== toChimeId(med.chime_id);
          const needsSave = !bound || Boolean(binding.file) || ringChanged || chimeChanged;
          const previewUrl = binding.preview || (med.strip_url ? resolveMediaUrl(med.strip_url) : null);
          return (
            <article
              key={med.id}
              data-testid={`strip-card-${index}`}
              className="rounded-[24px] border border-cream/10 bg-ink p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 items-center justify-center rounded-[10px] bg-surface text-[11px] font-extrabold text-cream/60">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <h3 className="truncate text-[16px] font-extrabold leading-tight text-cream">
                    {med.name}
                  </h3>
                </div>
                {bound ? (
                  <span
                    data-testid={`strip-bound-${index}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald px-2.5 py-1 text-[10.5px] font-extrabold text-ink"
                  >
                    <Check size={12} strokeWidth={3} aria-hidden="true" />
                    Bound
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full border border-cream/12 px-2.5 py-1 text-[10.5px] font-bold text-cream/40">
                    Not bound
                  </span>
                )}
              </div>

              <input
                ref={(element) => {
                  inputRefs.current[med.id] = element;
                }}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(event) => handleFile(med.id, event)}
                data-testid={`strip-file-input-${index}`}
                aria-label={`Take a photo of the ${med.name} strip`}
              />

              <button
                type="button"
                onClick={() => inputRefs.current[med.id]?.click()}
                data-testid={`strip-photo-button-${index}`}
                aria-label={`Take or change the photo of the ${med.name} strip`}
                className="mt-3 block w-full rounded-[16px] p-2 text-left transition active:scale-[0.99]"
                style={{ backgroundColor: binding.ring }}
              >
                {previewUrl ? (
                  <span className="relative block overflow-hidden rounded-[16px] bg-ink">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt={`${med.name} strip preview`}
                      className="aspect-[16/10] w-full object-cover"
                    />
                    <span className="absolute bottom-2 right-2 inline-flex items-center gap-1.5 rounded-full bg-ink/90 px-3 py-1.5 text-[11px] font-extrabold text-cream">
                      <Camera size={13} strokeWidth={2.5} aria-hidden="true" />
                      {bound && !binding.file ? "Change photo" : "Retake photo"}
                    </span>
                  </span>
                ) : (
                  <span className="flex min-h-[128px] flex-col items-center justify-center gap-2 rounded-[16px] border border-dashed border-cream/25 bg-ink px-3 text-center">
                    <span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-surface text-cream">
                      <Camera size={19} strokeWidth={2.4} aria-hidden="true" />
                    </span>
                    <span className="text-[13px] font-extrabold text-cream">Photo the blister pack</span>
                    <span className="text-[11.5px] text-cream/45">Tap to open the rear camera</span>
                  </span>
                )}
              </button>

              <div className="mt-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-cream/45">
                    Ring color
                  </span>
                  <span className="text-[11.5px] font-bold text-cream/70">
                    {RING_PALETTE.find((option) => option.value === binding.ring)?.label || "Custom"}
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2.5">
                  {RING_PALETTE.map((option) => {
                    const selected = binding.ring.toUpperCase() === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => chooseRing(med.id, option.value)}
                        aria-label={`${option.label} ring for ${med.name}`}
                        aria-pressed={selected}
                        data-testid={`ring-${index}-${option.label.toLowerCase()}`}
                        className={[
                          "flex h-12 w-12 items-center justify-center rounded-full border-2 transition active:scale-90",
                          selected ? "border-cream" : "border-transparent",
                        ].join(" ")}
                      >
                        <span
                          className="flex h-8 w-8 items-center justify-center rounded-full"
                          style={{ backgroundColor: option.value }}
                        >
                          {selected ? (
                            <Check size={16} strokeWidth={3.2} className="text-ink" aria-hidden="true" />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-3.5">
                <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-cream/45">
                  Chime · tap to hear
                </span>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {CHIMES.map((chime) => {
                    const selected = binding.chime === chime.id;
                    const Icon = chime.id === "deep-gong" ? Music : Bell;
                    return (
                      <button
                        key={chime.id}
                        type="button"
                        onClick={() => previewChime(med.id, chime.id)}
                        aria-pressed={selected}
                        aria-label={`${chime.label} chime for ${med.name}`}
                        data-testid={`chime-${index}-${chime.id}`}
                        className={[
                          "flex min-h-[60px] flex-col items-center justify-center gap-1 rounded-[10px] border px-1.5 py-2 text-[11px] font-extrabold leading-none transition active:scale-[0.97]",
                          selected
                            ? "border-cream bg-cream text-ink"
                            : "border-cream/12 bg-surface text-cream/65",
                        ].join(" ")}
                      >
                        <Icon size={14} strokeWidth={2.5} aria-hidden="true" />
                        {chime.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {binding.error ? (
                <p
                  role="alert"
                  className="mt-3 rounded-2xl border border-bronze/45 bg-bronze/10 px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-cream"
                >
                  {binding.error}
                </p>
              ) : null}

              <button
                type="button"
                onClick={() => void handleBind(med, index)}
                disabled={!needsSave || binding.busy}
                data-testid={`bind-strip-button-${index}`}
                className={[
                  "mt-3.5 flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[14px] px-4 text-[14px] font-extrabold transition active:scale-[0.985] disabled:cursor-default",
                  bound && !needsSave
                    ? "bg-emerald/15 text-emerald"
                    : "bg-cream text-ink disabled:opacity-40",
                ].join(" ")}
              >
                {binding.busy ? (
                  <Loader2 size={18} strokeWidth={2.5} className="cue-spin" aria-hidden="true" />
                ) : bound && !needsSave ? (
                  <Check size={18} strokeWidth={3} aria-hidden="true" />
                ) : (
                  <Camera size={17} strokeWidth={2.5} aria-hidden="true" />
                )}
                {binding.busy
                  ? "Binding…"
                  : bound && !needsSave
                    ? "Strip bound"
                    : bound
                      ? "Save strip changes"
                      : `Bind ${med.name} strip`}
              </button>
            </article>
          );
        })}
      </div>

      <div className="mt-4 flex items-center gap-2.5">
        <button
          type="button"
          onClick={onBack}
          data-testid="strips-back-button"
          className="flex min-h-[56px] items-center justify-center gap-1.5 rounded-[14px] border border-cream/15 bg-ink px-4 text-[14px] font-bold text-cream transition active:scale-[0.98]"
        >
          <ArrowLeft size={18} strokeWidth={2.5} aria-hidden="true" />
          Back
        </button>
        <button
          type="button"
          onClick={onContinue}
          disabled={!allBound}
          data-testid="strips-continue-button"
          className="flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-[14px] bg-cream px-4 text-[15px] font-extrabold text-ink transition active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Continue to voice
          <ArrowRight size={19} strokeWidth={2.6} aria-hidden="true" />
        </button>
      </div>
      {!allBound ? (
        <p className="mt-2.5 text-center text-[12px] font-semibold text-cream/45">
          Bind all {meds.length} strips to continue ({boundCount}/{meds.length})
        </p>
      ) : null}
    </section>
  );
}

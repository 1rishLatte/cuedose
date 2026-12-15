"use client";

import {
  ArrowRight,
  Camera,
  Check,
  ChevronRight,
  Image as ImageIcon,
  Info,
  Loader2,
  Moon,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Sunrise,
} from "lucide-react";
import { useRef, useState } from "react";
import { parseRx } from "@/lib/api";
import {
  doseLabel,
  MEAL_LABELS,
  SLOT_KEYS,
  SLOT_LABELS,
  unitsLabel,
} from "@/lib/demoData";
import type { DataSource, DoseSlot, RxParseResult } from "@/lib/types";
import type { SetupMed } from "./types";

interface StepRxProps {
  rx: RxParseResult | null;
  meds: SetupMed[];
  busyMedId: string | null;
  onParsed: (result: RxParseResult, source: DataSource) => void;
  onReset: () => void;
  onToggleSlot: (med: SetupMed, slot: DoseSlot) => void;
  onContinue: () => void;
}

const SLOT_ICONS: Record<DoseSlot, typeof Sunrise> = {
  morning: Sunrise,
  noon: Sun,
  night: Moon,
};

function pipelineLabels(rx: RxParseResult) {
  const extractor =
    rx.analysis.extractor === "gemini"
      ? { label: "Gemini extraction", ok: true }
      : { label: "Sample Rx fixture", ok: false };
  const analyzer =
    rx.analysis.analyzer === "adaption"
      ? { label: "Adaption analyzed", ok: true }
      : { label: "Rules fallback", ok: false };
  return { extractor, analyzer };
}

export function StepRx({
  rx,
  meds,
  busyMedId,
  onParsed,
  onReset,
  onToggleSlot,
  onContinue,
}: StepRxProps) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runParse(file: File | null, useSample = false) {
    if (parsing) return;
    setParsing(true);
    setError(null);
    try {
      const result = await parseRx(file, { useSample });
      const source: DataSource = result.source ?? "backend";
      onParsed(result, source);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read that prescription. Try again.");
    } finally {
      setParsing(false);
    }
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return objectUrl;
    });
    void runParse(file);
  }

  function handleReset() {
    if (preview) URL.revokeObjectURL(preview);
    setPreview(null);
    setError(null);
    onReset();
  }

  if (!rx) {
    return (
      <section
        className="rounded-[30px] border border-cream/10 bg-surface p-4"
        aria-label="Step 1: scan prescription"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[17px] bg-ink text-cream">
            <Camera size={22} strokeWidth={2.4} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-[19px] font-extrabold leading-tight tracking-[-0.02em] text-cream">
              Scan the prescription
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-cream/55">
              Photograph the handwritten Rx. Gemini reads it and Adaption (or local rules) decodes
              Indian shorthand like OD, 1-0-1 and 1/2.
            </p>
          </div>
        </div>

        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleFile}
          data-testid="rx-camera-input"
          aria-label="Take a photo of the prescription"
        />
        <input
          ref={uploadRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFile}
          data-testid="rx-upload-input"
          aria-label="Upload a prescription photo"
        />

        {preview ? (
          <div className="mt-5 overflow-hidden rounded-[24px] border border-cream/10 bg-ink p-2">
            <div className="relative overflow-hidden rounded-[18px]">
              <img src={preview} alt="Prescription preview" className="max-h-[260px] w-full object-cover" />
              {parsing ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#09090A]/80">
                  <Loader2 size={30} strokeWidth={2.4} className="cue-spin text-cream" aria-hidden="true" />
                  <span className="text-[12.5px] font-bold text-cream">Reading &amp; decoding…</span>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="mt-5 flex min-h-[168px] flex-col items-center justify-center rounded-[24px] border border-dashed border-cream/18 bg-ink px-4 py-6 text-center">
            {parsing ? (
              <>
                <Loader2 size={30} strokeWidth={2.4} className="cue-spin text-cream" aria-hidden="true" />
                <p className="mt-3 text-[13.5px] font-bold text-cream">Reading &amp; decoding…</p>
                <p className="mt-1 text-[12px] text-cream/45">
                  Gemini extraction → Adaption shorthand analysis → safety guardrails
                </p>
              </>
            ) : (
              <>
                <span className="flex h-12 w-12 items-center justify-center rounded-[17px] border border-cream/10 bg-surface text-cream/70">
                  <ImageIcon size={22} strokeWidth={2.2} aria-hidden="true" />
                </span>
                <p className="mt-3 text-[13.5px] font-bold text-cream">Point, shoot, done</p>
                <p className="mt-1 max-w-[250px] text-[12px] leading-relaxed text-cream/45">
                  Capture the full prescription on a flat, well-lit surface.
                </p>
              </>
            )}
          </div>
        )}

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => cameraRef.current?.click()}
            disabled={parsing}
            data-testid="rx-camera-button"
            className="flex min-h-[56px] items-center justify-center gap-2 rounded-[14px] bg-cream px-3 text-[14px] font-extrabold text-ink transition active:scale-[0.98] disabled:opacity-60"
          >
            <Camera size={18} strokeWidth={2.5} aria-hidden="true" />
            Take photo
          </button>
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            disabled={parsing}
            data-testid="rx-upload-button"
            className="flex min-h-[56px] items-center justify-center gap-2 rounded-[14px] border border-cream/15 bg-ink px-3 text-[14px] font-bold text-cream transition active:scale-[0.98] disabled:opacity-60"
          >
            <ImageIcon size={18} strokeWidth={2.4} aria-hidden="true" />
            Upload photo
          </button>
        </div>

        <div className="my-4 flex items-center gap-3" aria-hidden="true">
          <span className="h-px flex-1 bg-cream/10" />
          <span className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-cream/35">or</span>
          <span className="h-px flex-1 bg-cream/10" />
        </div>

        <button
          type="button"
          onClick={() => void runParse(null, true)}
          disabled={parsing}
          data-testid="use-sample-rx-button"
          className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[14px] border border-cream/15 bg-ink px-4 text-[14px] font-bold text-cream transition active:scale-[0.98] disabled:opacity-60"
        >
          {parsing ? (
            <Loader2 size={18} strokeWidth={2.4} className="cue-spin" aria-hidden="true" />
          ) : (
            <Sparkles size={18} strokeWidth={2.3} className="text-bronze" aria-hidden="true" />
          )}
          {parsing ? "Decoding shorthand…" : "Use sample prescription"}
        </button>
        <p className="mt-2 text-center text-[11.5px] leading-relaxed text-cream/40">
          Sample: Telma 40 OD AC · Dolo 650 0-1-0 PC · Glycomet GP 1 0-0-1/2 WF
        </p>

        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-2xl border border-bronze/45 bg-bronze/10 px-4 py-3 text-[13px] font-semibold leading-relaxed text-cream"
          >
            {error}
          </p>
        ) : null}
      </section>
    );
  }

  const { extractor, analyzer } = pipelineLabels(rx);
  const hasUnresolved = meds.some(
    (med) => med.needs_review || med.schedule.morning + med.schedule.noon + med.schedule.night <= 0,
  );

  return (
    <section
      className="rounded-[30px] border border-cream/10 bg-surface p-4"
      aria-label="Step 1: review prescription"
      data-testid="rx-review"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-emerald text-ink">
            <Check size={21} strokeWidth={3} aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-[18px] font-extrabold leading-tight tracking-[-0.02em] text-cream">
              Prescription decoded
            </h2>
            <p className="mt-0.5 text-[12px] text-cream/50">
              {meds.length} medicines extracted · review before continuing
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleReset}
          data-testid="rx-rescan-button"
          className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-[12px] border border-cream/15 bg-ink px-3 text-[12px] font-bold text-cream/80 active:scale-95"
        >
          <RotateCcw size={14} strokeWidth={2.4} aria-hidden="true" />
          Rescan
        </button>
      </div>

      <div className="mt-4 flex items-center gap-2 rounded-[18px] border border-cream/10 bg-ink p-2">
        <span className="flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-[13px] bg-surface px-2 text-center text-[11.5px] font-bold text-cream">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${extractor.ok ? "bg-emerald" : "bg-[#F59E0B]"}`}
            aria-hidden="true"
          />
          {extractor.label}
        </span>
        <ChevronRight size={15} strokeWidth={2.4} className="shrink-0 text-cream/30" aria-hidden="true" />
        <span className="flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-[13px] bg-surface px-2 text-center text-[11.5px] font-bold text-cream">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${analyzer.ok ? "bg-emerald" : "bg-[#F59E0B]"}`}
            aria-hidden="true"
          />
          {analyzer.label}
        </span>
      </div>

      {rx.analysis.used_fallback ? (
        <div className="mt-3 flex items-start gap-2.5 rounded-[18px] border border-[#F59E0B]/25 bg-[#F59E0B]/10 px-3.5 py-3">
          <Info size={16} strokeWidth={2.4} className="mt-0.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
          <p className="text-[12px] leading-relaxed text-cream/75">
            <span className="font-extrabold text-cream">Fallback active.</span>{" "}
            {rx.analysis.extractor === "sample_fixture"
              ? "Sample Rx fixture used. "
              : "Gemini read the photo. "}
            {rx.analysis.analyzer === "rules"
              ? "Adaption was unavailable — deterministic shorthand rules decoded the frequencies and meal timing."
              : "Adaption analyzed the shorthand."}{" "}
            Provider keys can be configured in{" "}
            <span className="font-mono text-[11px] text-cream">backend/.env</span>.
          </p>
        </div>
      ) : null}

      <div className="mt-4 flex flex-col gap-3">
        {meds.map((med, index) => {
          const total = med.schedule.morning + med.schedule.noon + med.schedule.night;
          const flagged = med.needs_review || total <= 0;
          const busy = busyMedId === med.id;
          return (
            <article
              key={med.id}
              data-testid={`rx-med-card-${index}`}
              className={[
                "rounded-[24px] border bg-ink p-3.5",
                flagged ? "border-[#F59E0B]/45" : "border-cream/10",
              ].join(" ")}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[10px] bg-surface text-[11px] font-extrabold text-cream/60">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <div className="min-w-0">
                    <h3 className="truncate text-[16.5px] font-extrabold leading-tight text-cream">
                      {med.name}
                    </h3>
                    <p className="mt-1 text-[12px] font-semibold text-cream/50">
                      {doseLabel(med.dose_per_intake)} · {MEAL_LABELS[med.meal_timing]}
                    </p>
                  </div>
                </div>
                {flagged ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-2 py-1 text-[10.5px] font-extrabold text-[#F59E0B]">
                    <ShieldAlert size={12} strokeWidth={2.6} aria-hidden="true" />
                    Needs review
                  </span>
                ) : null}
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label={`${med.name} schedule`}>
                {SLOT_KEYS.map((slot) => {
                  const value = med.schedule[slot];
                  const active = value > 0;
                  const SlotIcon = SLOT_ICONS[slot];
                  return (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => onToggleSlot(med, slot)}
                      disabled={busy}
                      aria-pressed={active}
                      aria-label={`${SLOT_LABELS[slot]} dose for ${med.name}`}
                      data-testid={`slot-${index}-${slot}`}
                      className={[
                        "flex min-h-[56px] flex-col items-center justify-center gap-0.5 rounded-[12px] border px-2 py-2 transition active:scale-[0.97] disabled:opacity-60",
                        active
                          ? "border-cream bg-cream text-ink"
                          : "border-cream/12 bg-surface text-cream/45",
                      ].join(" ")}
                    >
                      <span className="flex items-center gap-1.5">
                        <SlotIcon size={14} strokeWidth={2.5} aria-hidden="true" />
                        <span className="text-[11px] font-extrabold">{SLOT_LABELS[slot]}</span>
                      </span>
                      <span className="text-[13px] font-extrabold leading-none">
                        {active ? unitsLabel(value) : "—"}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                className={[
                  "mt-3 flex items-start gap-2 rounded-[16px] px-3 py-2.5 text-[11.5px] leading-relaxed",
                  flagged
                    ? "bg-[#F59E0B]/10 text-cream/85"
                    : "bg-surface text-cream/55",
                ].join(" ")}
              >
                {flagged ? (
                  <ShieldAlert size={14} strokeWidth={2.5} className="mt-0.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
                ) : (
                  <ShieldCheck size={14} strokeWidth={2.5} className="mt-0.5 shrink-0 text-emerald" aria-hidden="true" />
                )}
                <span>{med.safety_warning}</span>
              </div>
            </article>
          );
        })}
      </div>

      {hasUnresolved ? (
        <p className="mt-3 rounded-2xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-4 py-3 text-[12.5px] font-semibold leading-relaxed text-cream">
          Turn on at least one time slot for every highlighted medicine to continue.
        </p>
      ) : null}

      <button
        type="button"
        onClick={onContinue}
        disabled={hasUnresolved || busyMedId !== null}
        data-testid="rx-continue-button"
        className="mt-4 flex min-h-[58px] w-full items-center justify-center gap-2 rounded-[14px] bg-cream px-4 text-[15px] font-extrabold text-ink transition active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40"
      >
        Continue to strips
        <ArrowRight size={19} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </section>
  );
}

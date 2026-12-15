"use client";

import {
  buildDemoPlan,
  CHIME_ORDER,
  demoAudioUrls,
  DEMO_RX_MEDS,
  RING_ORDER,
  SAMPLE_ANALYSIS_FALLBACK_REASON,
  scheduleTotal,
  UNCLEAR_SCHEDULE_PREFIX,
} from "./demoData";
import { ApiError } from "./errors";
import { verifyFrameLocally } from "./imageSimilarity";
import type {
  DoseSchedule,
  Plan,
  RxMedication,
  RxParseResult,
  StripBindResult,
  VerifyStripResult,
  VoiceCloneResult,
  VoiceLanguage,
} from "./types";

const STORAGE_KEY = "cuedose_local_state_v2";

interface LocalState {
  published: Plan | null;
  draft: Plan | null;
}

function emptyState(): LocalState {
  return { published: null, draft: null };
}

function readState(): LocalState {
  if (typeof window === "undefined") return emptyState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<LocalState> | null;
    return {
      published: parsed && parsed.published ? parsed.published : null,
      draft: parsed && parsed.draft ? parsed.draft : null,
    };
  } catch {
    return emptyState();
  }
}

function writeState(state: LocalState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    throw new ApiError(
      "storage_full",
      "Phone storage is full. Reset with Quick Launch or bind a smaller strip photo.",
      507,
    );
  }
}

function rxFromMed(med: Plan["medications"][number]): RxMedication {
  return {
    id: med.id,
    name: med.name,
    dose_per_intake: med.dose_per_intake,
    schedule: { ...med.schedule },
    meal_timing: med.meal_timing,
    safety_warning: med.safety_warning,
    needs_review: med.needs_review,
  };
}

function uniqueSuffix(): string {
  const time = Date.now().toString(36);
  const random = Math.floor(Math.random() * 46656)
    .toString(36)
    .padStart(3, "0");
  return `${time}${random}`;
}

function recalcWarning(current: string, needsReview: boolean): string {
  const base = current.startsWith(UNCLEAR_SCHEDULE_PREFIX)
    ? current.slice(UNCLEAR_SCHEDULE_PREFIX.length)
    : current;
  return needsReview ? `${UNCLEAR_SCHEDULE_PREFIX}${base}` : base;
}

function ensureDraft(prescriptionId: string): { state: LocalState; draft: Plan } {
  const state = readState();
  if (!state.draft || state.draft.prescription_id !== prescriptionId) {
    throw new ApiError("not_found", "Draft plan not found. Scan a prescription again.", 404);
  }
  return { state, draft: state.draft };
}

// ------------------------------------------------------------------ public ops
export function seedOrResetLocal(): Plan {
  const published = buildDemoPlan("en");
  writeState({ published, draft: null });
  return published;
}

export function getCurrentLocal(): Plan {
  const state = readState();
  if (!state.published) {
    throw new ApiError("no_published_plan", "No published plan yet. Run Quick Launch first.", 404);
  }
  return state.published;
}

export function parseRxSampleLocal(): RxParseResult {
  const state = readState();
  const suffix = uniqueSuffix();
  const prescriptionId = `lrx_${suffix}`;
  const medications = DEMO_RX_MEDS.map((med, index) => ({
    ...med,
    id: `lmed_${suffix}_${index}`,
    schedule: { ...med.schedule },
    safety_warning: recalcWarning(med.safety_warning, med.needs_review),
    ring_color: RING_ORDER[index % RING_ORDER.length],
    chime_id: CHIME_ORDER[index % CHIME_ORDER.length],
    strip_url: null,
  }));
  // Faithful sample of the raw shorthand contract; local rules have populated schedules.
  const draft: Plan = {
    prescription_id: prescriptionId,
    language: "en",
    medications,
    audio_urls: demoAudioUrls("en"),
    voice_provider: "local_cue",
    audio_key: "pending",
    analysis: {
      extractor: "sample_fixture",
      extractor_model: "fixture-rx-v1",
      analyzer: "rules",
      analyzer_version: "rules-v1",
      used_fallback: true,
      fallback_reason: SAMPLE_ANALYSIS_FALLBACK_REASON,
      needs_review: medications.some((med) => med.needs_review),
      voice_provider: null,
    },
  };
  writeState({ ...state, draft });
  return {
    prescription_id: prescriptionId,
    medications: medications.map(rxFromMed),
    analysis: draft.analysis!,
  };
}

export function patchMedicationLocal(medicationId: string, schedule: DoseSchedule): RxMedication {
  const state = readState();
  const draft = state.draft;
  const med = draft?.medications.find((item) => item.id === medicationId);
  if (!draft || !med) {
    throw new ApiError("not_found", "Medication not found in the current draft.", 404);
  }
  const next: DoseSchedule = {
    morning: Number(schedule.morning) || 0,
    noon: Number(schedule.noon) || 0,
    night: Number(schedule.night) || 0,
  };
  const total = scheduleTotal(next);
  med.schedule = next;
  med.dose_per_intake = total > 0 ? Math.max(next.morning, next.noon, next.night) : 0;
  med.needs_review = total <= 0;
  med.safety_warning = recalcWarning(med.safety_warning, med.needs_review);
  writeState({ ...state, draft: { ...draft, medications: [...draft.medications] } });
  return rxFromMed(med);
}

async function fileToStripDataUrl(file: File): Promise<string> {
  if (typeof document !== "undefined" && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const maxSide = 900;
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#18181A";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
        return canvas.toDataURL("image/jpeg", 0.82);
      }
      bitmap.close();
    } catch {
      // fall through to raw data URL
    }
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new ApiError("invalid_image", "Could not read that photo.", 400));
    reader.readAsDataURL(file);
  });
}

export async function bindStripLocal(
  medicationId: string,
  file: File,
  ringColor: string,
  chimeId: string,
): Promise<StripBindResult> {
  const state = readState();
  const draft = state.draft;
  const med = draft?.medications.find((item) => item.id === medicationId);
  if (!draft || !med) {
    throw new ApiError("not_found", "Medication not found in the current draft.", 404);
  }
  if (!file.type.startsWith("image/")) {
    throw new ApiError("invalid_image", "Choose a photo file for the strip.", 400);
  }
  const dataUrl = await fileToStripDataUrl(file);
  med.strip_url = dataUrl;
  med.ring_color = ringColor.toUpperCase();
  med.chime_id = chimeId;
  writeState({ ...state, draft: { ...draft, medications: [...draft.medications] } });
  return {
    medication_id: medicationId,
    strip_url: dataUrl,
    ring_color: med.ring_color,
    chime_id: med.chime_id,
  };
}

export function cloneVoiceLocal(
  prescriptionId: string,
  language: VoiceLanguage,
  useSample: boolean,
): VoiceCloneResult {
  const { state, draft } = ensureDraft(prescriptionId);
  const audioUrls = demoAudioUrls(language);
  draft.language = language;
  draft.audio_urls = audioUrls;
  draft.voice_provider = "local_cue";
  draft.audio_key = `demo-${language}`;
  draft.analysis = {
    ...(draft.analysis || {
      extractor: "sample_fixture",
      analyzer: "rules",
      used_fallback: true,
      needs_review: false,
    }),
    voice_provider: "local_cue",
    fallback_reason: useSample
      ? "sample_voice_shortcut: pre-cached local cue audio used (no ElevenLabs key in static mode)"
      : "ELEVENLABS_API_KEY not configured; local cue audio used",
  };
  writeState({ ...state, draft });
  return {
    prescription_id: prescriptionId,
    language,
    provider: "local_cue",
    audio_key: draft.audio_key,
    audio_urls: audioUrls,
    cached: false,
    fallback_reason: draft.analysis.fallback_reason || null,
  };
}

export function activateLocal(prescriptionId: string): Plan {
  const { state, draft } = ensureDraft(prescriptionId);
  if (!draft.medications.length) {
    throw new ApiError("empty_plan", "Add at least one medicine before launching.", 409);
  }
  const missingStrips = draft.medications.filter((med) => !med.strip_url).map((med) => med.id);
  if (missingStrips.length) {
    throw new ApiError(
      "strip_not_bound",
      "Every medicine needs a bound strip photo before launching.",
      409,
      { medication_ids: missingStrips },
    );
  }
  const unresolved = draft.medications
    .filter((med) => med.needs_review || scheduleTotal(med.schedule) <= 0)
    .map((med) => med.id);
  if (unresolved.length) {
    throw new ApiError(
      "unresolved_medications",
      "Resolve highlighted schedules before launching.",
      409,
      { medication_ids: unresolved },
    );
  }
  const language = draft.language || "en";
  const audioUrls = demoAudioUrls(language);
  const published: Plan = {
    ...draft,
    language,
    audio_urls: audioUrls,
    voice_provider: "local_cue",
    audio_key: `demo-${language}`,
    medications: draft.medications.map((med) => ({
      ...med,
      schedule: { ...med.schedule },
    })),
    analysis: {
      ...(draft.analysis || {
        extractor: "sample_fixture",
        analyzer: "rules",
        used_fallback: true,
        needs_review: false,
      }),
      needs_review: false,
      voice_provider: "local_cue",
    },
  };
  writeState({ published, draft: null });
  return published;
}

export async function verifyStripLocal(
  frame: Blob,
  expectedMedicationId: string,
): Promise<VerifyStripResult> {
  const state = readState();
  const plan = state.published ?? buildDemoPlan("en");
  const references = plan.medications
    .filter((med): med is typeof med & { strip_url: string } => Boolean(med.strip_url))
    .map((med) => ({ id: med.id, url: med.strip_url }));
  if (!references.some((ref) => ref.id === expectedMedicationId)) {
    throw new ApiError("strip_not_bound", "No reference strip is bound to this medicine.", 409);
  }
  const result = await verifyFrameLocally(frame, expectedMedicationId, references);
  return {
    match: result.match,
    detected_medication_id: result.detected_medication_id,
    expected_medication_id: expectedMedicationId,
  };
}

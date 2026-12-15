import type {
  AudioUrls,
  DoseSchedule,
  DoseSlot,
  MealTiming,
  Plan,
  PlanMedication,
  RxMedication,
  VoiceLanguage,
} from "./types";

export const SLOT_KEYS: DoseSlot[] = ["morning", "noon", "night"];

export const SLOT_LABELS: Record<DoseSlot, string> = {
  morning: "Morning",
  noon: "Noon",
  night: "Night",
};

export const SLOT_TIMES: Record<DoseSlot, string> = {
  morning: "7:00 AM",
  noon: "1:00 PM",
  night: "9:00 PM",
};

export const MEAL_LABELS: Record<MealTiming, string> = {
  before_food: "Before food",
  with_food: "With food",
  after_food: "After food",
  anytime: "Anytime",
};

export interface RingOption {
  value: string;
  label: string;
}

export const RING_PALETTE: RingOption[] = [
  { value: "#22C55E", label: "Emerald" },
  { value: "#C98B55", label: "Bronze" },
  { value: "#F59E0B", label: "Amber" },
  { value: "#F3E7CC", label: "Butter" },
];

export interface ChimeOption {
  id: "soft-bell" | "bright-chime" | "deep-gong";
  label: string;
}

export const CHIMES: ChimeOption[] = [
  { id: "soft-bell", label: "Soft bell" },
  { id: "bright-chime", label: "Bright chime" },
  { id: "deep-gong", label: "Deep gong" },
];

export const RING_ORDER = ["#22C55E", "#C98B55", "#F59E0B", "#F3E7CC"];
export const CHIME_ORDER = ["soft-bell", "bright-chime", "deep-gong"] as const;

export const LANGUAGE_OPTIONS: { value: VoiceLanguage; label: string; native: string }[] = [
  { value: "ta", label: "Tamil", native: "தமிழ்" },
  { value: "hi", label: "Hindi", native: "हिंदी" },
  { value: "en", label: "English", native: "English" },
];

export const DEMO_RX_MEDS: RxMedication[] = [
  {
    id: "med-telma-40",
    name: "Telma 40",
    dose_per_intake: 1,
    schedule: { morning: 1, noon: 0, night: 0 },
    meal_timing: "before_food",
    safety_warning:
      "Blood-pressure medicine: may cause dizziness; stand up slowly and monitor BP.",
    needs_review: false,
  },
  {
    id: "med-dolo-650",
    name: "Dolo 650",
    dose_per_intake: 1,
    schedule: { morning: 0, noon: 1, night: 0 },
    meal_timing: "after_food",
    safety_warning: "Paracetamol: do not exceed 4 g in 24 hours; avoid alcohol.",
    needs_review: false,
  },
  {
    id: "med-glycomet-gp1",
    name: "Glycomet GP 1",
    dose_per_intake: 0.5,
    schedule: { morning: 0, noon: 0, night: 0.5 },
    meal_timing: "with_food",
    safety_warning:
      "Diabetes medicine: risk of low blood sugar; take with food and carry sugar.",
    needs_review: false,
  },
];

export const DEMO_STRIP_PATHS = [
  "/demo/strips/telma_40.png",
  "/demo/strips/dolo_650.png",
  "/demo/strips/glycomet_gp1.png",
];

export const UNCLEAR_SCHEDULE_PREFIX =
  "Schedule unclear — confirm with prescriber before taking. ";

export const SAMPLE_ANALYSIS_FALLBACK_REASON =
  "gemini_not_configured: sample extraction fixture used; adaption_not_configured: deterministic rules used; ELEVENLABS not configured: local cue audio used";

export function demoAudioUrls(language: VoiceLanguage): AudioUrls {
  return {
    morning: `/demo/audio/${language}/morning.mp3`,
    noon: `/demo/audio/${language}/noon.mp3`,
    night: `/demo/audio/${language}/night.mp3`,
    match_confirm: `/demo/audio/${language}/match_confirm.mp3`,
    mismatch_warn: `/demo/audio/${language}/mismatch_warn.mp3`,
  };
}

export function buildDemoPlan(language: VoiceLanguage = "en", prescriptionId = "demo-rx-001"): Plan {
  const medications: PlanMedication[] = DEMO_RX_MEDS.map((med, index) => ({
    ...med,
    schedule: { ...med.schedule },
    ring_color: RING_ORDER[index % RING_ORDER.length],
    chime_id: CHIME_ORDER[index % CHIME_ORDER.length],
    strip_url: DEMO_STRIP_PATHS[index % DEMO_STRIP_PATHS.length],
  }));
  return {
    prescription_id: prescriptionId,
    language,
    medications,
    audio_urls: demoAudioUrls(language),
    voice_provider: "local_cue",
    audio_key: `demo-${language}`,
    analysis: {
      extractor: "sample_fixture",
      extractor_model: "fixture-rx-v1",
      analyzer: "rules",
      analyzer_version: "rules-v1",
      used_fallback: true,
      fallback_reason: SAMPLE_ANALYSIS_FALLBACK_REASON,
      needs_review: false,
      voice_provider: "local_cue",
    },
  };
}

export function scheduleTotal(schedule: DoseSchedule): number {
  return schedule.morning + schedule.noon + schedule.night;
}

export function doseLabel(dose: number): string {
  if (dose === 0.5) return "½ tablet";
  if (dose === 0.25) return "¼ tablet";
  if (dose === 1) return "1 tablet";
  if (dose === 2) return "2 tablets";
  return `${Number.isInteger(dose) ? dose : dose.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")} tablets`;
}

export function unitsLabel(units: number): string {
  if (units === 0.5) return "½";
  if (units === 0.25) return "¼";
  return Number.isInteger(units) ? String(units) : units.toFixed(1);
}

/** Local time-of-day slot: morning 05–11, noon 12–16, night otherwise. */
export function getCurrentSlot(date: Date = new Date()): DoseSlot {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "noon";
  return "night";
}

export function isDoseSlot(value: string | null | undefined): value is DoseSlot {
  return value === "morning" || value === "noon" || value === "night";
}

export function isVoiceLanguage(value: string | null | undefined): value is VoiceLanguage {
  return value === "ta" || value === "hi" || value === "en";
}

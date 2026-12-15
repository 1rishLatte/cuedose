export type DoseSlot = "morning" | "noon" | "night";
export type MealTiming = "before_food" | "with_food" | "after_food" | "anytime";
export type VoiceLanguage = "ta" | "hi" | "en";
export type VoiceProvider = "elevenlabs" | "local_cue";
export type DataSource = "backend" | "local";

export type DoseSchedule = Record<DoseSlot, number>;

export interface AnalysisMeta {
  extractor: "gemini" | "sample_fixture";
  extractor_model?: string | null;
  analyzer: "adaption" | "rules";
  analyzer_version?: string;
  used_fallback: boolean;
  fallback_reason?: string | null;
  needs_review: boolean;
  voice_provider?: VoiceProvider | null;
}

export interface RxMedication {
  id: string;
  name: string;
  dose_per_intake: number;
  schedule: DoseSchedule;
  meal_timing: MealTiming;
  safety_warning: string;
  needs_review: boolean;
}

export interface RxParseResult {
  prescription_id: string;
  medications: RxMedication[];
  analysis: AnalysisMeta;
  source?: DataSource;
}

export interface PlanMedication extends RxMedication {
  ring_color: string;
  chime_id: string;
  strip_url: string | null;
}

export interface AudioUrls {
  morning: string;
  noon: string;
  night: string;
  match_confirm: string;
  mismatch_warn: string;
}

export interface Plan {
  prescription_id: string;
  language: VoiceLanguage;
  medications: PlanMedication[];
  audio_urls: AudioUrls;
  voice_provider: VoiceProvider;
  audio_key: string;
  analysis?: AnalysisMeta;
}

export interface VoiceCloneResult {
  prescription_id: string;
  language: VoiceLanguage;
  provider: VoiceProvider;
  audio_key: string;
  audio_urls: AudioUrls;
  cached: boolean;
  fallback_reason: string | null;
  source?: DataSource;
}

export interface VerifyStripResult {
  match: boolean;
  detected_medication_id: string | null;
  expected_medication_id: string;
}

export interface HandoffCreateResult {
  token: string;
  expires_at: string;
  expires_in_seconds: number;
}

export interface StripBindResult {
  medication_id: string;
  strip_url: string;
  ring_color: string;
  chime_id: string;
}

export interface ProviderCapability {
  name: string;
  model: string | null;
  configured: boolean;
  fallback: string;
}

export interface HealthResponse {
  status: "ok";
  providers: {
    extractor: ProviderCapability;
    analyzer: ProviderCapability;
    voice: ProviderCapability;
  };
}

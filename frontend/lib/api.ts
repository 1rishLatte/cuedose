"use client";

import { getApiBaseUrl } from "./assets";
import { isVoiceLanguage } from "./demoData";
import { ApiError, isNetworkLike } from "./errors";
import * as local from "./localEngine";
import type {
  DoseSchedule,
  HandoffCreateResult,
  Plan,
  RxMedication,
  RxParseResult,
  StripBindResult,
  VerifyStripResult,
  VoiceCloneResult,
  VoiceLanguage,
} from "./types";

export { ApiError } from "./errors";

interface RequestOptions {
  timeoutMs?: number;
}

async function request<T>(path: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<T> {
  const base = getApiBaseUrl();
  if (!base) {
    throw new ApiError("no_backend", "No backend configured.", 0, undefined, true);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 25000);
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timeout);
    throw new ApiError(
      "network_error",
      error instanceof DOMException && error.name === "AbortError"
        ? "The CueDose backend took too long to respond."
        : "Could not reach the CueDose backend.",
      0,
      undefined,
      true,
    );
  }
  clearTimeout(timeout);

  if (!response.ok) {
    let code = "http_error";
    let message = `Request failed (${response.status}).`;
    let details: Record<string, unknown> | undefined;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") {
        message = body.detail;
      } else if (body.detail && typeof body.detail === "object") {
        const detail = body.detail as Record<string, unknown>;
        code = typeof detail.code === "string" ? detail.code : code;
        message = typeof detail.message === "string" ? detail.message : message;
        details = detail;
      }
    } catch {
      // keep defaults
    }
    throw new ApiError(code, message, response.status, details);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError("invalid_response", "The backend returned an unreadable response.", 502);
  }
}

function localParseResult(): RxParseResult {
  const result = local.parseRxSampleLocal();
  return { ...result, source: "local" };
}

// ------------------------------------------------------------------- plan/demo
export async function seedOrReset(): Promise<Plan> {
  if (getApiBaseUrl()) {
    try {
      return await request<Plan>("/api/demo/seed-or-reset", { method: "POST" }, { timeoutMs: 20000 });
    } catch (error) {
      if (isNetworkLike(error)) return local.seedOrResetLocal();
      throw error;
    }
  }
  return local.seedOrResetLocal();
}

export interface GetCurrentPlanOptions {
  /** Hand-off token from a caregiver QR link. Strict: failures are surfaced, never replaced by local demo data. */
  handoffToken?: string | null;
  /** When false, backend errors are thrown instead of falling back to the browser engine. */
  allowFallback?: boolean;
}

export async function getCurrentPlan(options: GetCurrentPlanOptions = {}): Promise<Plan> {
  const { handoffToken, allowFallback = true } = options;

  if (handoffToken) {
    if (!getApiBaseUrl()) {
      throw new ApiError("backend_required", "Phone hand-off needs the CueDose backend.", 503);
    }
    return await request<Plan>(
      `/api/plan/current?handoff=${encodeURIComponent(handoffToken)}`,
      { method: "GET" },
      { timeoutMs: 20000 },
    );
  }

  if (!allowFallback) {
    if (!getApiBaseUrl()) {
      throw new ApiError("backend_required", "Phone hand-off needs the CueDose backend.", 503);
    }
    return await request<Plan>("/api/plan/current", { method: "GET" }, { timeoutMs: 12000 });
  }

  if (getApiBaseUrl()) {
    try {
      return await request<Plan>("/api/plan/current", { method: "GET" }, { timeoutMs: 12000 });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        // No published plan (or backend not seeded): fall back to local published/seed.
        try {
          return local.getCurrentLocal();
        } catch {
          return local.seedOrResetLocal();
        }
      }
      if (isNetworkLike(error)) {
        try {
          return local.getCurrentLocal();
        } catch {
          return local.seedOrResetLocal();
        }
      }
      throw error;
    }
  }
  try {
    return local.getCurrentLocal();
  } catch {
    return local.seedOrResetLocal();
  }
}

// ------------------------------------------------------------------ hand-off
export async function createHandoff(prescriptionId: string): Promise<HandoffCreateResult> {
  if (!getApiBaseUrl()) {
    throw new ApiError(
      "backend_required",
      "Phone hand-off needs the CueDose backend. Connect it and try again.",
      503,
    );
  }
  return await request<HandoffCreateResult>(
    "/api/handoff/create",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prescription_id: prescriptionId }),
    },
    { timeoutMs: 20000 },
  );
}

// ------------------------------------------------------------------ rx pipeline
export interface ParseRxOptions {
  /** Use the deterministic sample prescription (fixture + rules), never calling live vision/analyzer providers. */
  useSample?: boolean;
}

export async function parseRx(
  file?: File | null,
  options: ParseRxOptions = {},
): Promise<RxParseResult> {
  if (getApiBaseUrl()) {
    const form = new FormData();
    if (file && !options.useSample) form.append("file", file, file.name || "prescription.jpg");
    if (options.useSample) form.append("use_sample", "true");
    try {
      const result = await request<RxParseResult>(
        "/api/rx/parse",
        { method: "POST", body: form },
        { timeoutMs: options.useSample ? 30000 : 70000 },
      );
      return { ...result, source: "backend" };
    } catch (error) {
      if (isNetworkLike(error)) return localParseResult();
      throw error;
    }
  }
  return localParseResult();
}

export async function patchMedication(
  medicationId: string,
  schedule: DoseSchedule,
  source: "backend" | "local",
): Promise<RxMedication> {
  if (source === "backend" && getApiBaseUrl()) {
    return await request<RxMedication>(
      `/api/medications/${encodeURIComponent(medicationId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schedule }),
      },
      { timeoutMs: 15000 },
    );
  }
  return local.patchMedicationLocal(medicationId, schedule);
}

export async function bindStrip(
  medicationId: string,
  file: File,
  ringColor: string,
  chimeId: string,
  source: "backend" | "local",
): Promise<StripBindResult> {
  if (source === "backend" && getApiBaseUrl()) {
    const form = new FormData();
    form.append("file", file, file.name || "strip.jpg");
    form.append("medication_id", medicationId);
    form.append("ring_color", ringColor);
    form.append("chime_id", chimeId);
    return await request<StripBindResult>(
      "/api/strips/bind",
      { method: "POST", body: form },
      { timeoutMs: 30000 },
    );
  }
  return await local.bindStripLocal(medicationId, file, ringColor, chimeId);
}

export interface VoiceCloneOptions {
  sample?: Blob | null;
  sampleName?: string;
  sampleMime?: string;
  useSample?: boolean;
  source?: "backend" | "local";
}

export async function cloneVoice(
  prescriptionId: string,
  language: VoiceLanguage,
  options: VoiceCloneOptions = {},
): Promise<VoiceCloneResult> {
  const source = options.source ?? "local";
  if (source === "backend" && getApiBaseUrl()) {
    const form = new FormData();
    form.append("prescription_id", prescriptionId);
    form.append("language", language);
    form.append("use_sample", options.useSample ? "true" : "false");
    if (options.sample && !options.useSample) {
      const mime = options.sampleMime || options.sample.type || "audio/webm";
      const name = options.sampleName || "voice.webm";
      form.append("sample", options.sample, name);
    }
    const result = await request<VoiceCloneResult>(
      "/api/voice/clone",
      { method: "POST", body: form },
      { timeoutMs: 140000 },
    );
    return { ...result, source: "backend" };
  }
  if (!isVoiceLanguage(language)) {
    throw new ApiError("bad_language", "language must be one of ta, hi, en.", 422);
  }
  const result = local.cloneVoiceLocal(prescriptionId, language, Boolean(options.useSample));
  return { ...result, source: "local" };
}

export async function activatePlan(
  prescriptionId: string,
  source: "backend" | "local",
): Promise<Plan> {
  if (source === "backend" && getApiBaseUrl()) {
    return await request<Plan>(
      "/api/plan/activate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prescription_id: prescriptionId }),
      },
      { timeoutMs: 140000 },
    );
  }
  return local.activateLocal(prescriptionId);
}

// ---------------------------------------------------------------- strip verify
export async function verifyStrip(frame: Blob, expectedMedicationId: string): Promise<VerifyStripResult> {
  if (getApiBaseUrl()) {
    const form = new FormData();
    const mime = frame.type || "image/jpeg";
    const ext = mime.includes("png") ? "png" : "jpg";
    form.append("frame", frame, `frame.${ext}`);
    form.append("expected_medication_id", expectedMedicationId);
    try {
      return await request<VerifyStripResult>(
        "/api/verify/strip",
        { method: "POST", body: form },
        { timeoutMs: 22000 },
      );
    } catch (error) {
      if (isNetworkLike(error)) {
        // If the backend IDs are unavailable locally, still run the local image check.
        return await local.verifyStripLocal(frame, expectedMedicationId);
      }
      throw error;
    }
  }
  return await local.verifyStripLocal(frame, expectedMedicationId);
}

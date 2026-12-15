"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Camera, Check, CircleAlert, ShieldAlert } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StripRing } from "@/components/patient/StripRing";
import { ZeroTextLoading } from "@/components/patient/ZeroTextLoading";
import { AppMenu } from "@/components/shell/AppMenu";
import { getCurrentPlan, verifyStrip } from "@/lib/api";
import { resolveMediaUrl } from "@/lib/assets";
import { playVoiceWithCue, stopVoice, unlockAudio } from "@/lib/audio";
import { buildDemoPlan, getCurrentSlot, isDoseSlot } from "@/lib/demoData";
import { HAPTIC_MATCH, HAPTIC_MISMATCH, vibrate } from "@/lib/haptics";
import type { DoseSlot, Plan, PlanMedication, VerifyStripResult } from "@/lib/types";

type Phase = "loading" | "requesting" | "ready" | "verifying" | "match" | "mismatch";
type CameraMode = "live" | "simulated";

export default function VerifyPage() {
  return (
    <Suspense fallback={<ZeroTextLoading />}>
      <VerifyScreen />
    </Suspense>
  );
}

function VerifyScreen() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const medId = searchParams.get("med");
  const slotParam = searchParams.get("slot");

  const [plan, setPlan] = useState<Plan | null>(null);
  const [expected, setExpected] = useState<PlanMedication | null>(null);
  const [slot, setSlot] = useState<DoseSlot>("morning");
  const [referenceUrl, setReferenceUrl] = useState<string>("");
  const [phase, setPhase] = useState<Phase>("loading");
  const [cameraMode, setCameraMode] = useState<CameraMode>("simulated");

  const phaseRef = useRef<Phase>("loading");
  const mountedRef = useRef(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timersRef = useRef<number[]>([]);

  const updatePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  // Load the published plan and resolve the expected medicine.
  useEffect(() => {
    let cancelled = false;
    const applyPlan = (loaded: Plan) => {
      if (cancelled) return;
      const resolvedSlot: DoseSlot = isDoseSlot(slotParam) ? slotParam : getCurrentSlot();
      const list = loaded.medications;
      const picked =
        list.find((med) => med.id === medId) ||
        list.find((med) => med.schedule[resolvedSlot] > 0) ||
        list[0] ||
        null;
      setPlan(loaded);
      setSlot(resolvedSlot);
      setExpected(picked);
      setReferenceUrl(picked?.strip_url ? resolveMediaUrl(picked.strip_url) : "");
      updatePhase(picked ? "requesting" : "loading");
    };
    getCurrentPlan()
      .then(applyPlan)
      .catch(() => applyPlan(buildDemoPlan("en")));
    return () => {
      cancelled = true;
    };
  }, [medId, slotParam, updatePhase]);

  // Request the rear camera; fall back to a simulated viewfinder showing the reference strip.
  const expectedId = expected?.id ?? null;
  useEffect(() => {
    if (!expectedId) return;
    let cancelled = false;
    updatePhase("requesting");
    setCameraMode("simulated");

    const start = async () => {
      try {
        if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
          throw new Error("camera_unavailable");
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        setCameraMode("live");
        updatePhase("ready");
      } catch {
        if (!cancelled) {
          setCameraMode("simulated");
          updatePhase("ready");
        }
      }
    };
    void start();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, [expectedId, referenceUrl, updatePhase]);

  // Attach the stream to the video element when live mode renders it.
  useEffect(() => {
    const video = videoRef.current;
    if (cameraMode === "live" && streamRef.current && video) {
      video.srcObject = streamRef.current;
      void video.play().catch(() => undefined);
    }
  }, [cameraMode]);

  // Unmount cleanup: stop camera, timers and audio.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current = [];
      stopVoice();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const dropCount = useMemo(() => {
    if (!expected) return 1;
    const units = expected.schedule[slot] ?? expected.dose_per_intake ?? 1;
    return Math.max(1, Math.min(3, Math.ceil(units)));
  }, [expected, slot]);

  const enterMatch = useCallback(() => {
    updatePhase("match");
    vibrate(HAPTIC_MATCH);
    unlockAudio();
    playVoiceWithCue(plan?.audio_urls.match_confirm || "", "confirm", 220);
    const timer = window.setTimeout(() => {
      if (mountedRef.current) {
        router.replace(`/patient?slot=${slot}`);
      }
    }, 2700);
    timersRef.current.push(timer);
  }, [plan?.audio_urls.match_confirm, router, slot, updatePhase]);

  const enterMismatch = useCallback(() => {
    updatePhase("mismatch");
    vibrate(HAPTIC_MISMATCH);
    unlockAudio();
    playVoiceWithCue(plan?.audio_urls.mismatch_warn || "", "alert", 300);
  }, [plan?.audio_urls.mismatch_warn, updatePhase]);

  const resetToReady = useCallback(() => {
    stopVoice();
    updatePhase("ready");
  }, [updatePhase]);

  const captureVideoFrame = useCallback(async (video: HTMLVideoElement): Promise<Blob> => {
    if (!video.videoWidth || !video.videoHeight) throw new Error("video_not_ready");
    const maxWidth = 960;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no_canvas");
    ctx.drawImage(video, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("frame_encode_failed"))),
        "image/jpeg",
        0.86,
      );
    });
  }, []);

  const runVerification = useCallback(
    async (override?: { blob: Blob; simulateWrong: boolean }) => {
      if (!expected) return;
      updatePhase("verifying");
      try {
        let frame: Blob | null = override?.blob ?? null;
        if (!frame) {
          if (cameraMode === "live" && videoRef.current) {
            frame = await captureVideoFrame(videoRef.current);
          } else {
            const response = await fetch(referenceUrl);
            if (!response.ok) throw new Error("reference_fetch_failed");
            frame = await response.blob();
          }
        }
        let result: VerifyStripResult;
        try {
          result = await verifyStrip(frame, expected.id);
        } catch {
          result = { match: false, detected_medication_id: null, expected_medication_id: expected.id };
        }
        if (!mountedRef.current) return;
        const isMatch = override?.simulateWrong ? false : Boolean(result.match);
        if (isMatch) enterMatch();
        else enterMismatch();
      } catch {
        if (mountedRef.current) enterMismatch();
      }
    },
    [cameraMode, captureVideoFrame, enterMatch, enterMismatch, expected, referenceUrl, updatePhase],
  );

  const handleViewfinder = useCallback(() => {
    if (phaseRef.current !== "ready") return;
    unlockAudio();
    void runVerification();
  }, [runVerification]);

  const handleSimulateMismatch = useCallback(async () => {
    if (!expected || phaseRef.current !== "ready" || !plan) return;
    unlockAudio();
    const other = plan.medications.find((med) => med.id !== expected.id && med.strip_url);
    let blob: Blob | null = null;
    if (other?.strip_url) {
      try {
        const response = await fetch(resolveMediaUrl(other.strip_url));
        if (response.ok) blob = await response.blob();
      } catch {
        blob = null;
      }
    }
    if (!blob) {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 560;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#18181A";
        ctx.fillRect(0, 0, 800, 560);
        ctx.fillStyle = "#F59E0B";
        for (let x = -560; x < 800; x += 110) {
          ctx.save();
          ctx.translate(x, 0);
          ctx.rotate(-Math.PI / 5);
          ctx.fillRect(0, -200, 42, 1200);
          ctx.restore();
        }
        ctx.fillStyle = "#F3E7CC";
        for (let i = 0; i < 6; i += 1) {
          ctx.beginPath();
          ctx.arc(160 + (i % 3) * 240, 200 + Math.floor(i / 3) * 170, 38, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    }
    if (!blob) {
      enterMismatch();
      return;
    }
    await runVerification({ blob, simulateWrong: true });
  }, [enterMismatch, expected, plan, runVerification]);

  if (!expected || !plan) {
    return <ZeroTextLoading />;
  }

  const showLoader = phase === "loading" || phase === "requesting";
  const pipVisible = phase !== "match" && phase !== "mismatch";
  const dropPositions = dropCount === 1 ? [98] : dropCount === 2 ? [52, 122] : [34, 98, 162];

  return (
    <main
      className="relative h-[100dvh] w-full overflow-hidden bg-ink text-cream"
      data-testid="verify-screen"
      data-phase={phase}
      data-camera={cameraMode}
    >
      <AppMenu variant="zero" placement="floating" />

      {/* Viewfinder / simulated reference view */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Capture medicine strip to verify"
        aria-disabled={phase !== "ready"}
        data-testid="viewfinder"
        onClick={handleViewfinder}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleViewfinder();
          }
        }}
        className="absolute inset-0 h-full w-full cursor-pointer select-none outline-none disabled:cursor-default"
      >
        {cameraMode === "live" ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="absolute inset-0 h-full w-full bg-ink object-cover"
            aria-hidden="true"
          />
        ) : referenceUrl ? (
          <div className="absolute inset-0 flex items-center justify-center bg-ink px-5">
            <div className="w-full">
              <StripRing src={referenceUrl} ringColor={expected.ring_color || "#F3E7CC"} className="rounded-[32px] p-2.5" />
            </div>
          </div>
        ) : (
          <div className="absolute inset-0 bg-ink" />
        )}

        {/* Flat viewfinder corner brackets */}
        <span aria-hidden="true" className="pointer-events-none absolute left-5 top-[calc(5.4rem+env(safe-area-inset-top))] h-11 w-11 rounded-tl-[20px] border-l-[3px] border-t-[3px] border-cream/70" />
        <span aria-hidden="true" className="pointer-events-none absolute right-5 top-[calc(5.4rem+env(safe-area-inset-top))] h-11 w-11 rounded-tr-[20px] border-r-[3px] border-t-[3px] border-cream/70" />
        <span aria-hidden="true" className="pointer-events-none absolute bottom-[calc(7.4rem+env(safe-area-inset-bottom))] left-5 h-11 w-11 rounded-bl-[20px] border-b-[3px] border-l-[3px] border-cream/70" />
        <span aria-hidden="true" className="pointer-events-none absolute bottom-[calc(7.4rem+env(safe-area-inset-bottom))] right-5 h-11 w-11 rounded-br-[20px] border-b-[3px] border-r-[3px] border-cream/70" />

        {phase === "ready" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-[calc(2.1rem+env(safe-area-inset-bottom))] flex justify-center"
          >
            <span className="relative flex h-[76px] w-[76px] items-center justify-center rounded-full border-2 border-cream bg-ink text-cream shadow-[0_10px_24px_rgba(0,0,0,0.45)]">
              <span className="cue-pulse-ring absolute -inset-2 rounded-full border-2 border-cream/40" />
              <Camera size={31} strokeWidth={2.3} />
            </span>
          </span>
        ) : null}
      </div>

      {/* PiP reference strip inside its color ring */}
      {pipVisible ? (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-40 mx-auto flex w-full max-w-md justify-end px-4 pt-[max(0.85rem,env(safe-area-inset-top))]">
          <div
            className="pointer-events-auto rounded-[22px] p-[5px] shadow-[0_10px_26px_rgba(0,0,0,0.45)]"
            style={{ backgroundColor: expected.ring_color || "#F3E7CC" }}
            data-testid="reference-pip"
          >
            {referenceUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={referenceUrl}
                alt=""
                draggable={false}
                className="h-[72px] w-[98px] rounded-[16px] bg-ink object-cover"
              />
            ) : (
              <span className="block h-[72px] w-[98px] rounded-[16px] bg-ink" />
            )}
          </div>
        </div>
      ) : null}

      {/* Camera-request / plan-loading overlay: icon-only pulsing ring */}
      <AnimatePresence>
        {showLoader ? (
          <motion.div
            key="loader"
            data-testid="camera-loader"
            className="absolute inset-0 z-20 flex items-center justify-center bg-ink"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="relative flex h-28 w-28 items-center justify-center">
              <span className="cue-pulse-ring absolute inset-0 rounded-full border-[3px] border-cream" />
              <span className="relative flex h-[68px] w-[68px] items-center justify-center rounded-full bg-cream text-ink">
                <Camera size={32} strokeWidth={2.3} aria-hidden="true" />
              </span>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Silent verifying overlay: pulsing Butter Cream rings, zero text */}
      <AnimatePresence>
        {phase === "verifying" ? (
          <motion.div
            key="verifying"
            data-testid="verify-loader"
            className="absolute inset-0 z-30 flex items-center justify-center bg-[#18181A]/80"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="relative flex h-36 w-36 items-center justify-center">
              <motion.span
                aria-hidden="true"
                className="absolute inset-0 rounded-full border-[3px] border-cream/25"
                animate={{ scale: [0.86, 1.08, 0.86], opacity: [0.4, 1, 0.4] }}
                transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
              />
              <motion.span
                aria-hidden="true"
                className="absolute inset-4 rounded-full border-[3px] border-cream/60"
                animate={{ scale: [1.06, 0.88, 1.06], opacity: [0.5, 1, 0.5] }}
                transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
              />
              <span
                aria-hidden="true"
                className="cue-spin absolute inset-9 rounded-full border-[4px] border-transparent border-r-cream border-t-cream"
              />
              <span className="relative h-5 w-5 rounded-full bg-cream" aria-hidden="true" />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Discreet corner mismatch trigger (testing / demo). Icon-only. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 mx-auto flex w-full max-w-md justify-end px-4 pb-[max(1.2rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            void handleSimulateMismatch();
          }}
          disabled={phase !== "ready"}
          data-testid="simulate-mismatch-button"
          aria-label="Simulate a wrong strip"
          className={[
            "pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full border border-cream/20 bg-ink text-cream/70 transition active:scale-90",
            phase === "ready" ? "opacity-100" : "pointer-events-none opacity-0",
          ].join(" ")}
        >
          <ShieldAlert size={19} strokeWidth={2.3} aria-hidden="true" />
        </button>
      </div>

      {/* Mismatch: amber screen pulse + enlarged reference strip */}
      <AnimatePresence>
        {phase === "mismatch" ? (
          <motion.div
            key="mismatch"
            data-testid="mismatch-overlay"
            role="button"
            tabIndex={0}
            aria-label="Wrong strip. Tap to try again."
            onClick={resetToReady}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                resetToReady();
              }
            }}
            className="absolute inset-0 z-30 flex items-center justify-center bg-[#09090A]/85 px-6 outline-none"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-[#F59E0B]"
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 0.94, 0.12, 0.9, 0.14, 0.72, 0] }}
              transition={{ duration: 1.7, times: [0, 0.1, 0.26, 0.4, 0.56, 0.72, 1], ease: "easeInOut" }}
            />
            <motion.div
              className="relative w-full max-w-[330px] rounded-[32px] border-[3px] border-[#F59E0B] bg-surface p-4 shadow-card"
              initial={{ scale: 0.86, opacity: 0 }}
              animate={{ scale: [0.86, 1.09, 1.04], opacity: 1 }}
              transition={{ duration: 0.75, times: [0, 0.65, 1], ease: "easeOut" }}
            >
              <StripRing
                src={referenceUrl}
                ringColor={expected.ring_color || "#F3E7CC"}
                className="rounded-[28px] p-2"
              />
              <div className="mt-4 flex items-center justify-center gap-3" aria-hidden="true">
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#F59E0B] text-ink">
                  <CircleAlert size={25} strokeWidth={2.6} />
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-bronze" />
                  <span className="h-2 w-2 rounded-full bg-[#F59E0B]" />
                  <span className="h-2 w-2 rounded-full bg-cream/30" />
                </span>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Match: solid green flood + droplets falling into a water glass + check */}
      <AnimatePresence>
        {phase === "match" ? (
          <motion.div
            key="match"
            data-testid="match-overlay"
            aria-label="Correct strip"
            className="absolute inset-0 z-[60] flex flex-col items-center justify-center bg-emerald text-ink"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.28 }}
          >
            <div className="relative h-[264px] w-[230px]">
              {dropPositions.map((left, index) => (
                <motion.span
                  key={index}
                  aria-hidden="true"
                  className="absolute top-0"
                  style={{ left }}
                  initial={{ y: -46, opacity: 0, scale: 0.9 }}
                  animate={{ y: [-42, 78], opacity: [0, 1, 1, 0], scale: [0.9, 1.06, 0.82] }}
                  transition={{
                    duration: 0.82,
                    delay: 0.3 + index * 0.2,
                    repeat: 2,
                    repeatDelay: 0.14,
                    ease: "easeIn",
                  }}
                >
                  <svg width="36" height="42" viewBox="0 0 64 76" fill="none">
                    <path
                      d="M32 4C25 16 10 28 10 46a22 22 0 0 0 44 0C54 28 39 16 32 4Z"
                      fill="#F3E7CC"
                      stroke="#18181A"
                      strokeWidth="5"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M21 43c.5-7 4.5-12 9-16"
                      stroke="#18181A"
                      strokeOpacity="0.25"
                      strokeWidth="4"
                      strokeLinecap="round"
                    />
                  </svg>
                </motion.span>
              ))}

              <svg
                className="absolute bottom-0 left-1/2 -translate-x-1/2"
                width="178"
                height="190"
                viewBox="0 0 170 190"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M28 20h114l-12 142a10 10 0 0 1-10 9H50a10 10 0 0 1-10-9L28 20Z"
                  fill="#18181A"
                  fillOpacity="0.1"
                  stroke="#18181A"
                  strokeWidth="8"
                  strokeLinejoin="round"
                />
                <motion.path
                  d="M39 116h92l-7.5 46a8 8 0 0 1-7.9 6.5H54.4a8 8 0 0 1-7.9-6.5L39 116Z"
                  fill="#F3E7CC"
                  initial={{ opacity: 0, scaleY: 0.2 }}
                  animate={{ opacity: [0.35, 0.72, 0.9], scaleY: [0.2, 0.7, 1] }}
                  transition={{ delay: 1.05, duration: 0.95, ease: "easeOut" }}
                  style={{ transformOrigin: "85px 168px" }}
                />
                <motion.path
                  d="M39 118c14-8 23 6 37-1s25 5 37-1 14 2 18-1"
                  stroke="#18181A"
                  strokeWidth="6"
                  strokeLinecap="round"
                  fill="none"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: [0, 1, 0.82] }}
                  transition={{ delay: 1.25, duration: 0.7 }}
                />
                <path
                  d="M24 20h122"
                  stroke="#18181A"
                  strokeWidth="9"
                  strokeLinecap="round"
                />
              </svg>
            </div>

            <motion.div
              className="mt-5 flex h-20 w-20 items-center justify-center rounded-full border-[5px] border-ink bg-cream text-ink"
              initial={{ scale: 0.5, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: 0.18, type: "spring", damping: 14, stiffness: 260 }}
              aria-hidden="true"
            >
              <Check size={40} strokeWidth={3.4} />
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </main>
  );
}

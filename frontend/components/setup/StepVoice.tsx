"use client";

import {
  ArrowLeft,
  Check,
  Info,
  Loader2,
  Mic,
  Play,
  Sparkles,
  Square,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cloneVoice } from "@/lib/api";
import { playChime, playVoice, stopVoice, unlockAudio } from "@/lib/audio";
import { LANGUAGE_OPTIONS } from "@/lib/demoData";
import type {
  DataSource,
  VoiceCloneResult,
  VoiceLanguage,
  VoiceProvider,
} from "@/lib/types";

interface StepVoiceProps {
  prescriptionId: string;
  language: VoiceLanguage;
  voice: VoiceCloneResult | null;
  voiceDirty: boolean;
  source: DataSource;
  onLanguageChange: (language: VoiceLanguage) => void;
  onVoiceChange: (voice: VoiceCloneResult) => void;
  onBack: () => void;
}

const MAX_MS = 30_000;
const RING_RADIUS = 68;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const IDLE_BARS = [
  10, 18, 26, 16, 34, 22, 42, 28, 18, 30, 14, 22, 12, 20, 32, 18, 26, 14, 10, 22, 30, 16, 24, 12,
  20, 14, 10, 12,
];

interface AudioContextWithWebkit extends Window {
  webkitAudioContext?: typeof AudioContext;
}

export function StepVoice({
  prescriptionId,
  language,
  voice,
  voiceDirty,
  source,
  onLanguageChange,
  onVoiceChange,
  onBack,
}: StepVoiceProps) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [bars, setBars] = useState<number[]>(IDLE_BARS);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const tickRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const mountedRef = useRef(true);

  const releaseMedia = useCallback(() => {
    if (tickRef.current !== null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    try {
      sourceNodeRef.current?.disconnect();
    } catch {
      // ignore
    }
    sourceNodeRef.current = null;
    analyserRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const recorder = mediaRecorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        try {
          if (recorder.state !== "inactive") recorder.stop();
        } catch {
          // ignore
        }
        mediaRecorderRef.current = null;
      }
      releaseMedia();
      stopVoice();
    };
  }, [releaseMedia]);

  const activeVoice = voice && voice.language === language ? voice : null;
  const progress = Math.min(1, elapsed / MAX_MS);
  const secondsLeft = Math.max(0, Math.ceil((MAX_MS - elapsed) / 1000));

  async function submitVoice(blob: Blob, ext: string, mime: string) {
    if (!mountedRef.current) return;
    setProcessing(true);
    setError(null);
    try {
      const result = await cloneVoice(prescriptionId, language, {
        sample: blob,
        sampleName: `voice-sample.${ext}`,
        sampleMime: mime,
        useSample: false,
        source,
      });
      if (mountedRef.current) {
        onVoiceChange(result);
        setBars(IDLE_BARS);
        setElapsed(0);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Could not process that voice sample.");
      }
    } finally {
      if (mountedRef.current) setProcessing(false);
    }
  }

  function stopRecording() {
    const recorder = mediaRecorderRef.current;
    if (tickRef.current !== null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    if (!recorder) return;
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      releaseMedia();
      setRecording(false);
    }
  }

  async function startRecording() {
    if (recording || processing) return;
    setError(null);
    unlockAudio();
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Voice recording isn't supported in this browser. Use the Sample Voice shortcut below.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const preferred = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
      let options: MediaRecorderOptions | undefined;
      for (const mime of preferred) {
        if (typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(mime)) {
          options = { mimeType: mime };
          break;
        }
      }
      const recorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        releaseMedia();
        mediaRecorderRef.current = null;
        if (mountedRef.current) {
          setRecording(false);
          setError("Recording failed. Try again or use the Sample Voice shortcut.");
        }
      };
      recorder.onstop = () => {
        const chunks = chunksRef.current;
        chunksRef.current = [];
        const mime = recorder.mimeType || options?.mimeType || "audio/webm";
        const blob = new Blob(chunks, { type: mime });
        releaseMedia();
        mediaRecorderRef.current = null;
        if (!mountedRef.current) return;
        setRecording(false);
        if (blob.size < 100) {
          setError("That recording was too short. Tap the mic and speak for a few seconds.");
          setBars(IDLE_BARS);
          setElapsed(0);
          return;
        }
        const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
        void submitVoice(blob, ext, mime);
      };

      // Waveform analyser
      try {
        const audioWindow = window as AudioContextWithWebkit;
        const Ctor = window.AudioContext || audioWindow.webkitAudioContext;
        if (Ctor) {
          const ctx = new Ctor();
          audioCtxRef.current = ctx;
          void ctx.resume().catch(() => undefined);
          const inputNode = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          inputNode.connect(analyser);
          sourceNodeRef.current = inputNode;
          analyserRef.current = analyser;
        }
      } catch {
        // Waveform is decorative; recording still works without an analyser.
      }

      recorder.start(250);
      setRecording(true);
      setElapsed(0);
      startRef.current = Date.now();
      tickRef.current = window.setInterval(() => {
        const ms = Date.now() - startRef.current;
        if (mountedRef.current) setElapsed(ms);
        const analyser = analyserRef.current;
        if (analyser && mountedRef.current) {
          const data = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteTimeDomainData(data);
          const timeSec = performance.now() / 1000;
          const next = Array.from({ length: IDLE_BARS.length }, (_, index) => {
            const sample = Math.abs((data[(index * 2) % data.length] - 128) / 128);
            // Gentle baseline shimmer keeps the waveform visibly alive even in a quiet room.
            const shimmer = 3 + 4.5 * Math.abs(Math.sin(index * 0.58 + timeSec * 5.2));
            return Math.max(8, Math.min(64, 8 + sample * 150 + shimmer));
          });
          setBars(next);
        }
        if (ms >= MAX_MS) stopRecording();
      }, 100);
    } catch (err) {
      releaseMedia();
      mediaRecorderRef.current = null;
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        setError("Microphone permission was blocked. Allow mic access or use the Sample Voice shortcut.");
      } else if (name === "NotFoundError") {
        setError("No microphone was found. Use the Sample Voice shortcut below.");
      } else {
        setError("Could not start the microphone. Use the Sample Voice shortcut below.");
      }
    }
  }

  async function handleSampleVoice() {
    if (processing || recording) return;
    unlockAudio();
    setProcessing(true);
    setError(null);
    setElapsed(0);
    setBars(IDLE_BARS);
    try {
      const result = await cloneVoice(prescriptionId, language, { useSample: true, source });
      if (mountedRef.current) onVoiceChange(result);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Could not prepare the sample voice.");
      }
    } finally {
      if (mountedRef.current) setProcessing(false);
    }
  }

  function previewVoice(clip: VoiceCloneResult) {
    unlockAudio();
    setPreviewing(true);
    playVoice(clip.audio_urls.morning, {
      onEnd: () => setPreviewing(false),
      onError: () => {
        setPreviewing(false);
        playChime("soft-bell");
      },
    });
  }

  function renderProviderCard(clip: VoiceCloneResult) {
    const eleven = clip.provider === "elevenlabs";
    const provider: VoiceProvider = clip.provider;
    return (
      <div
        data-testid="voice-result"
        data-provider={provider}
        className={[
          "rounded-[22px] border p-3.5",
          eleven ? "border-emerald/40 bg-emerald/10" : "border-[#F59E0B]/35 bg-[#F59E0B]/10",
        ].join(" ")}
      >
        <div className="flex items-start gap-2.5">
          <span
            className={[
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
              eleven ? "bg-emerald text-ink" : "bg-[#F59E0B] text-ink",
            ].join(" ")}
          >
            {eleven ? (
              <Check size={17} strokeWidth={3} aria-hidden="true" />
            ) : (
              <Info size={17} strokeWidth={2.6} aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-display text-[15px] font-extrabold leading-tight tracking-[-0.01em] text-cream">
              {eleven ? "ElevenLabs voice ready" : "Pre-cached voice ready"}
            </p>
            <p className="mt-1 text-[12px] leading-relaxed text-cream/65">
              {eleven
                ? "Five plan-matched clips were synthesized with ElevenLabs and cached for the patient screen."
                : "No live ElevenLabs synthesis ran in this session, so pre-cached spoken demo clips will play. Connect the backend with ELEVENLABS_API_KEY to synthesize your family voice."}
            </p>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => previewVoice(clip)}
            data-testid="voice-preview-button"
            aria-label="Play morning voice preview"
            className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-[12px] bg-ink px-3 text-[12.5px] font-extrabold text-cream transition active:scale-[0.98]"
          >
            {previewing ? (
              <Volume2 size={17} strokeWidth={2.5} className="text-bronze" aria-hidden="true" />
            ) : (
              <Play size={16} strokeWidth={2.6} fill="currentColor" className="text-bronze" aria-hidden="true" />
            )}
            {previewing ? "Playing morning clip…" : "Preview morning clip"}
          </button>
          <span
            className={[
              "shrink-0 rounded-full border px-2.5 py-1.5 text-[10.5px] font-extrabold",
              eleven
                ? "border-emerald/40 text-emerald"
                : "border-[#F59E0B]/40 text-[#F59E0B]",
            ].join(" ")}
          >
            {eleven ? (clip.cached ? "Cached" : "Synthesized") : "Pre-cached"}
          </span>
        </div>
      </div>
    );
  }

  return (
    <section
      className="rounded-[30px] border border-cream/10 bg-surface p-4"
      aria-label="Step 3: family voice cloning"
      data-testid="voice-step"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[17px] bg-ink text-cream">
          <Mic size={22} strokeWidth={2.4} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="text-[19px] font-extrabold leading-tight tracking-[-0.02em] text-cream">
            Add a family voice
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream/55">
            Record up to 30 seconds in your own voice. ElevenLabs clones it and turns the finalized
            plan into five gentle clips in your language.
          </p>
        </div>
      </div>

      <div className="mt-4">
        <p className="text-[11px] font-extrabold uppercase tracking-[0.15em] text-cream/45">
          Voice language
        </p>
        <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-label="Voice language">
          {LANGUAGE_OPTIONS.map((option) => {
            const selected = language === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => onLanguageChange(option.value)}
                disabled={recording || processing}
                aria-pressed={selected}
                data-testid={`language-${option.value}`}
                className={[
                  "flex min-h-[58px] flex-col items-center justify-center rounded-[12px] border px-2 py-2 transition active:scale-[0.97] disabled:opacity-60",
                  selected
                    ? "border-cream bg-cream text-ink"
                    : "border-cream/12 bg-ink text-cream/70",
                ].join(" ")}
              >
                <span className="text-[13.5px] font-extrabold leading-tight">{option.label}</span>
                <span
                  className={[
                    "mt-0.5 text-[11px] font-semibold",
                    selected ? "text-ink/55" : "text-cream/40",
                  ].join(" ")}
                >
                  {option.native}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4 rounded-[24px] border border-cream/10 bg-ink p-4">
        <div className="relative mx-auto flex h-[152px] w-[152px] items-center justify-center">
          <svg className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 152 152" aria-hidden="true">
            <circle cx="76" cy="76" r={RING_RADIUS} fill="none" stroke="#F3E7CC" strokeOpacity="0.12" strokeWidth="6" />
            <circle
              cx="76"
              cy="76"
              r={RING_RADIUS}
              fill="none"
              stroke="#D9A066"
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * progress}
              data-testid="countdown-ring"
            />
          </svg>
          <button
            type="button"
            onClick={() => (recording ? stopRecording() : void startRecording())}
            disabled={processing}
            data-testid="record-voice-button"
            aria-label={recording ? "Stop recording voice sample" : "Record a 30 second voice sample"}
            className={[
              "relative flex h-[112px] w-[112px] items-center justify-center rounded-full text-ink transition active:scale-95 disabled:opacity-70",
              recording ? "bg-cream" : "bg-bronze",
            ].join(" ")}
          >
            {processing ? (
              <Loader2 size={36} strokeWidth={2.6} className="cue-spin" aria-hidden="true" />
            ) : recording ? (
              <Square size={30} strokeWidth={2.6} fill="currentColor" aria-hidden="true" />
            ) : (
              <Mic size={40} strokeWidth={2.3} aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="mt-3 flex h-16 items-end justify-center gap-[3px]" aria-hidden="true" data-testid="voice-waveform">
          {bars.map((height, index) => (
            <span
              key={index}
              className={[
                "w-[4px] rounded-full transition-[height] duration-75",
                recording ? (index % 3 === 0 ? "bg-bronze" : "bg-cream/70") : "bg-cream/20",
              ].join(" ")}
              style={{ height: `${Math.round(recording ? height : IDLE_BARS[index])}px` }}
            />
          ))}
        </div>

        <p
          className="mt-3 text-center text-[12.5px] font-bold text-cream/70"
          data-testid="recorder-status"
          aria-live="polite"
        >
          {processing
            ? "Cloning voice & building 5 clips…"
            : recording
              ? `${secondsLeft}s left · tap to stop`
              : "Tap the mic and speak naturally for up to 30 seconds"}
        </p>
      </div>

      <button
        type="button"
        onClick={() => void handleSampleVoice()}
        disabled={recording || processing}
        data-testid="use-sample-voice-button"
        className="mt-3 flex min-h-[56px] w-full items-center justify-center gap-2 rounded-[14px] border border-cream/15 bg-ink px-4 text-[14px] font-extrabold text-cream transition active:scale-[0.98] disabled:opacity-50"
      >
        <Sparkles size={17} strokeWidth={2.4} className="text-bronze" aria-hidden="true" />
        Use Sample Voice
      </button>

      {error ? (
        <p
          role="alert"
          data-testid="voice-error"
          className="mt-3 rounded-2xl border border-bronze/45 bg-bronze/10 px-3.5 py-3 text-[12.5px] font-semibold leading-relaxed text-cream"
        >
          {error}
        </p>
      ) : null}

      {voiceDirty ? (
        <p className="mt-3 flex items-start gap-2 rounded-2xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3.5 py-3 text-[12px] font-semibold leading-relaxed text-cream/80">
          <Info size={15} strokeWidth={2.4} className="mt-0.5 shrink-0 text-[#F59E0B]" aria-hidden="true" />
          The plan or language changed after voice generation. Tap Launch and CueDose will refresh
          the clips automatically before opening the patient view.
        </p>
      ) : null}

      {activeVoice ? <div className="mt-3">{renderProviderCard(activeVoice)}</div> : null}

      <button
        type="button"
        onClick={onBack}
        disabled={recording || processing}
        data-testid="voice-back-button"
        className="mt-4 flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[14px] border border-cream/15 bg-ink px-4 text-[14px] font-bold text-cream transition active:scale-[0.98] disabled:opacity-50"
      >
        <ArrowLeft size={18} strokeWidth={2.5} aria-hidden="true" />
        Back to strips
      </button>
    </section>
  );
}

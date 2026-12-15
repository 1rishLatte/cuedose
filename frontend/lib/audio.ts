"use client";

import { resolveMediaUrl } from "./assets";

type AudioContextCtor = typeof AudioContext;

let audioCtx: AudioContext | null = null;
let currentAudio: HTMLAudioElement | null = null;
let currentEnded: (() => void) | null = null;
let cueTimers: number[] = [];

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (audioCtx) return audioCtx;
  const w = window as typeof window & { webkitAudioContext?: AudioContextCtor };
  const Ctor = window.AudioContext || w.webkitAudioContext;
  if (!Ctor) return null;
  try {
    audioCtx = new Ctor();
  } catch {
    audioCtx = null;
  }
  return audioCtx;
}

/** Call synchronously inside a tap/click handler so later playback is allowed. */
export function unlockAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => undefined);
  }
  // A near-silent tick reliably unlocks iOS Safari's audio pipeline.
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.02);
  } catch {
    // ignore
  }
}

export type ChimeKind =
  | "soft-bell"
  | "bright-chime"
  | "deep-gong"
  | "confirm"
  | "alert";

interface NoteSpec {
  freq: number;
  start: number;
  dur: number;
  type: OscillatorType;
  gain: number;
  rise?: number;
}

const CHIMES: Record<ChimeKind, NoteSpec[]> = {
  "soft-bell": [
    { freq: 659.25, start: 0, dur: 0.65, type: "sine", gain: 0.12 },
    { freq: 987.77, start: 0.14, dur: 0.8, type: "sine", gain: 0.08 },
  ],
  "bright-chime": [
    { freq: 783.99, start: 0, dur: 0.5, type: "triangle", gain: 0.1 },
    { freq: 1046.5, start: 0.11, dur: 0.55, type: "triangle", gain: 0.09 },
    { freq: 1318.51, start: 0.22, dur: 0.7, type: "sine", gain: 0.1 },
  ],
  "deep-gong": [
    { freq: 196, start: 0, dur: 1.1, type: "sine", gain: 0.2 },
    { freq: 293.66, start: 0.04, dur: 0.9, type: "triangle", gain: 0.09 },
  ],
  confirm: [
    { freq: 523.25, start: 0, dur: 0.32, type: "triangle", gain: 0.11 },
    { freq: 659.25, start: 0.09, dur: 0.32, type: "triangle", gain: 0.11 },
    { freq: 783.99, start: 0.18, dur: 0.34, type: "triangle", gain: 0.11 },
    { freq: 1046.5, start: 0.27, dur: 0.65, type: "sine", gain: 0.13 },
    { freq: 1318.51, start: 0.4, dur: 0.55, type: "sine", gain: 0.07 },
  ],
  alert: [
    { freq: 196, start: 0, dur: 0.22, type: "sawtooth", gain: 0.08, rise: 0.01 },
    { freq: 164.81, start: 0.3, dur: 0.24, type: "sawtooth", gain: 0.09, rise: 0.01 },
    { freq: 164.81, start: 0.64, dur: 0.34, type: "sawtooth", gain: 0.1, rise: 0.01 },
  ],
};

export function playChime(kind: ChimeKind): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => undefined);
  }
  const specs = CHIMES[kind] || CHIMES["soft-bell"];
  const base = ctx.currentTime + 0.02;
  for (const note of specs) {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.freq, base + note.start);
      const startAt = base + note.start;
      const endAt = startAt + note.dur;
      const peak = Math.max(0.0002, note.gain);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(peak, startAt + (note.rise ?? 0.012));
      gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
      osc.connect(gain).connect(ctx.destination);
      osc.start(startAt);
      osc.stop(endAt + 0.03);
    } catch {
      // ignore individual note failures
    }
  }
}

export function stopVoice(): void {
  for (const timer of cueTimers) window.clearTimeout(timer);
  cueTimers = [];
  if (currentAudio) {
    try {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.removeAttribute("src");
      currentAudio.load();
    } catch {
      // ignore
    }
    currentAudio = null;
  }
  currentEnded = null;
}

export interface PlayVoiceOptions {
  onEnd?: () => void;
  onError?: () => void;
}

/** Play an MP3 clip (voice or local cue). Never throws; resolves playback errors via callback. */
export function playVoice(url: string, options: PlayVoiceOptions = {}): void {
  if (typeof window === "undefined" || !url) {
    options.onError?.();
    return;
  }
  stopVoice();
  const audio = new Audio();
  audio.preload = "auto";
  audio.setAttribute("playsinline", "true");
  currentAudio = audio;
  let settled = false;
  const cleanup = () => {
    if (currentAudio === audio) {
      currentAudio = null;
      currentEnded = null;
    }
  };
  audio.onended = () => {
    if (settled) return;
    settled = true;
    cleanup();
    options.onEnd?.();
  };
  audio.onerror = () => {
    if (settled) return;
    settled = true;
    cleanup();
    options.onError?.();
  };
  currentEnded = () => {
    if (settled) return;
    settled = true;
    cleanup();
    options.onEnd?.();
  };
  audio.src = resolveMediaUrl(url);
  const playPromise = audio.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch(() => {
      if (settled) return;
      settled = true;
      cleanup();
      options.onError?.();
    });
  }
}

/** Chime first, then play the ElevenLabs/cue clip. Falls back to the chime if audio fails. */
export function playVoiceWithCue(url: string, chime: ChimeKind, delayMs = 260): void {
  stopVoice();
  playChime(chime);
  const timer = window.setTimeout(() => {
    cueTimers = cueTimers.filter((t) => t !== timer);
    playVoice(url, { onError: () => playChime(chime) });
  }, delayMs);
  cueTimers.push(timer);
}

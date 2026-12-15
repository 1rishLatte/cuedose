"use client";

import { resolveMediaUrl } from "./assets";
import { ApiError } from "./errors";

export const LOCAL_MATCH_THRESHOLD = 0.86;

interface Features {
  hist: number[];
  gray: number[];
  bits: number[];
}

export interface StripReference {
  id: string;
  url: string;
}

type DecodedImage = ImageBitmap | HTMLImageElement;

async function decodeBlob(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob);
    } catch {
      // fall through to <img>
    }
  }
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ApiError("invalid_image", "Could not read image data.", 400));
    };
    img.src = url;
  });
}

function drawToData(source: DecodedImage, width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new ApiError("canvas_unavailable", "Image analysis is unavailable on this device.", 500);
  ctx.fillStyle = "#18181A";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source as CanvasImageSource, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

function extractFeatures(source: DecodedImage): Features {
  // 1) RGB histogram (6 bins per channel) at 64x64
  const data64 = drawToData(source, 64, 64);
  const bins = 6;
  const counts = new Array<number>(bins * bins * bins).fill(0);
  const pixelCount = 64 * 64;
  for (let i = 0; i < data64.length; i += 4) {
    const r = Math.min(bins - 1, Math.floor(data64[i] / 43));
    const g = Math.min(bins - 1, Math.floor(data64[i + 1] / 43));
    const b = Math.min(bins - 1, Math.floor(data64[i + 2] / 43));
    counts[(r * bins + g) * bins + b] += 1;
  }
  let norm = 0;
  const hist = counts.map((count) => {
    const value = count / pixelCount;
    norm += value * value;
    return value;
  });
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < hist.length; i += 1) hist[i] /= norm;

  // 2) Normalized 16x16 grayscale correlation
  const data16 = drawToData(source, 16, 16);
  const grayRaw: number[] = [];
  for (let i = 0; i < data16.length; i += 4) {
    grayRaw.push(0.299 * data16[i] + 0.587 * data16[i + 1] + 0.114 * data16[i + 2]);
  }
  const mean = grayRaw.reduce((sum, value) => sum + value, 0) / grayRaw.length;
  const centered = grayRaw.map((value) => value - mean);
  const grayNorm = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0)) || 1;
  const gray = centered.map((value) => value / grayNorm);

  // 3) 9x8 difference hash
  const data98 = drawToData(source, 9, 8);
  const gray98: number[] = [];
  for (let i = 0; i < data98.length; i += 4) {
    gray98.push(0.299 * data98[i] + 0.587 * data98[i + 1] + 0.114 * data98[i + 2]);
  }
  const bits: number[] = [];
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      bits.push(gray98[row * 9 + col] > gray98[row * 9 + col + 1] ? 1 : 0);
    }
  }
  return { hist, gray, bits };
}

function similarity(a: Features, b: Features): number {
  let histCos = 0;
  for (let i = 0; i < a.hist.length; i += 1) histCos += a.hist[i] * b.hist[i];
  histCos = Math.max(0, Math.min(1, histCos));

  let corr = 0;
  for (let i = 0; i < a.gray.length; i += 1) corr += a.gray[i] * b.gray[i];
  const corr01 = Math.max(0, Math.min(1, (corr + 1) / 2));

  let same = 0;
  for (let i = 0; i < a.bits.length; i += 1) same += a.bits[i] === b.bits[i] ? 1 : 0;
  const hammingSim = same / a.bits.length;

  return 0.55 * histCos + 0.2 * corr01 + 0.25 * hammingSim;
}

async function featuresFromBlob(blob: Blob): Promise<Features> {
  const image = await decodeBlob(blob);
  try {
    return extractFeatures(image);
  } finally {
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
  }
}

async function fetchReferenceFeatures(reference: StripReference): Promise<Features> {
  const url = resolveMediaUrl(reference.url);
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new ApiError("reference_unreachable", "Could not load the reference strip photo.", 0, undefined, true);
  }
  if (!response.ok) {
    throw new ApiError("reference_unreachable", "Could not load the reference strip photo.", response.status);
  }
  return await featuresFromBlob(await response.blob());
}

/**
 * Local best-effort verification used when no backend is reachable.
 * Mirrors backend Pillow fallback: color histogram + grayscale correlation + dHash.
 */
export async function verifyFrameLocally(
  frame: Blob,
  expectedId: string,
  references: StripReference[],
): Promise<{ match: boolean; detected_medication_id: string | null }> {
  const expected = references.find((ref) => ref.id === expectedId);
  if (!expected) {
    throw new ApiError("strip_not_bound", "No reference strip is bound to this medicine.", 409);
  }
  let frameFeatures: Features;
  try {
    frameFeatures = await featuresFromBlob(frame);
  } catch {
    throw new ApiError("invalid_image", "Could not read the captured frame.", 400);
  }
  const ordered = [expected, ...references.filter((ref) => ref.id !== expectedId)];
  let expectedScore = -1;
  let bestId = expectedId;
  let bestScore = -1;
  for (const ref of ordered) {
    const features = await fetchReferenceFeatures(ref);
    const score = similarity(frameFeatures, features);
    if (ref.id === expectedId) expectedScore = score;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestId = ref.id;
    }
  }
  const match = bestId === expectedId && expectedScore >= LOCAL_MATCH_THRESHOLD;
  const detected = match
    ? expectedId
    : bestId !== expectedId && bestScore >= LOCAL_MATCH_THRESHOLD
      ? bestId
      : null;
  return { match, detected_medication_id: detected };
}

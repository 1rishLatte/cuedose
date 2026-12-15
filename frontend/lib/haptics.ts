export function vibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    // Vibration is an optional enhancement.
  }
}

export const HAPTIC_MATCH = 200;
export const HAPTIC_MISMATCH = [150, 100, 150];

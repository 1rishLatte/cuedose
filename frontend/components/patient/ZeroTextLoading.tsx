"use client";

import { Droplet } from "lucide-react";

/** Icon-only loading state — no text nodes. */
export function ZeroTextLoading() {
  return (
    <main
      className="relative flex min-h-[100dvh] flex-col items-center justify-center bg-ink"
      data-testid="zero-text-loading"
      aria-busy="true"
      aria-label="Loading"
    >
      <div className="relative flex h-28 w-28 items-center justify-center">
        <span className="cue-pulse-ring absolute inset-0 rounded-full border-[3px] border-cream" aria-hidden="true" />
        <span className="relative flex h-[70px] w-[70px] items-center justify-center rounded-full bg-cream text-bronze-deep">
          <Droplet size={34} strokeWidth={2.4} fill="currentColor" aria-hidden="true" />
        </span>
      </div>
    </main>
  );
}

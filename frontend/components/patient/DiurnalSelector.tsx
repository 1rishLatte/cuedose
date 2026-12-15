"use client";

import { Moon, Sun, Sunrise } from "lucide-react";
import { SLOT_KEYS } from "@/lib/demoData";
import { unlockAudio } from "@/lib/audio";
import type { DoseSlot } from "@/lib/types";

interface DiurnalSelectorProps {
  value: DoseSlot;
  onChange: (slot: DoseSlot) => void;
}

const ICONS: Record<DoseSlot, typeof Sunrise> = {
  morning: Sunrise,
  noon: Sun,
  night: Moon,
};

const LABELS: Record<DoseSlot, string> = {
  morning: "Morning",
  noon: "Noon",
  night: "Night",
};

/** Zero-text diurnal slot selector: Sunrise / Zenith Sun / Crescent Moon. */
export function DiurnalSelector({ value, onChange }: DiurnalSelectorProps) {
  return (
    <div
      role="tablist"
      aria-label="Time of day"
      data-testid="diurnal-selector"
      className="flex items-center gap-1 rounded-full border border-cream/10 bg-surface p-1.5 shadow-[0_10px_28px_rgba(0,0,0,0.35)]"
    >
      {SLOT_KEYS.map((slot) => {
        const Icon = ICONS[slot];
        const selected = value === slot;
        return (
          <button
            key={slot}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={LABELS[slot]}
            data-testid={`slot-button-${slot}`}
            onClick={() => {
              unlockAudio();
              onChange(slot);
            }}
            className={[
              "flex h-14 w-14 items-center justify-center rounded-full transition-colors duration-200 active:scale-95",
              selected ? "bg-cream text-bronze-deep" : "bg-transparent text-cream/40",
            ].join(" ")}
          >
            <Icon size={26} strokeWidth={2.4} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

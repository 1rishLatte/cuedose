"use client";

import { motion } from "framer-motion";
import { useId } from "react";

function DropletGlyph({ size, kind }: { size: number; kind: "full" | "half" }) {
  const rawId = useId();
  const clipId = `drop-clip-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const path = "M32 4C25 16 10 28 10 46a22 22 0 0 0 44 0C54 28 39 16 32 4Z";
  return (
    <svg
      width={Math.round(size * 0.84)}
      height={size}
      viewBox="0 0 64 76"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {kind === "half" ? (
        <defs>
          <clipPath id={clipId}>
            <rect x="0" y="0" width="32" height="76" />
          </clipPath>
        </defs>
      ) : null}
      <path
        d={path}
        fill={kind === "full" ? "#C98B55" : "#F3E7CC"}
        stroke="#18181A"
        strokeWidth="4.5"
        strokeLinejoin="round"
      />
      {kind === "half" ? (
        <path d={path} fill="#C98B55" clipPath={`url(#${clipId})`} />
      ) : (
        <path
          d="M20 43c.5-8 5.5-14 10.5-19"
          stroke="#F3E7CC"
          strokeWidth="4"
          strokeLinecap="round"
          opacity="0.9"
        />
      )}
      {kind === "half" ? (
        <path
          d="M32 8v63"
          stroke="#18181A"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray="3 5"
          opacity="0.55"
        />
      ) : null}
    </svg>
  );
}

interface DoseDropletsProps {
  count: number;
  size?: number;
}

/**
 * Renders 0.5 as a half-filled droplet, 1 as one full droplet, 2 as two full
 * droplets (and e.g. 1.5 as one full + one half). Flat fills + pulsing outline
 * rings only — no gradients.
 */
export function DoseDroplets({ count, size = 64 }: DoseDropletsProps) {
  const safeCount = Number.isFinite(count) && count > 0 ? count : 0;
  const full = Math.floor(safeCount + 1e-9);
  const remainder = safeCount - full;
  const glyphs: ("full" | "half")[] = [
    ...Array.from({ length: full }, () => "full" as const),
    ...(remainder > 1e-6 ? ["half" as const] : []),
  ];
  if (glyphs.length === 0) return null;

  return (
    <div
      className="flex items-center justify-center gap-0.5"
      role="img"
      aria-label={`Dose: ${safeCount} tablet${safeCount === 1 ? "" : "s"}`}
      data-testid="dose-droplets"
      data-count={safeCount}
    >
      {glyphs.map((kind, index) => (
        <div
          key={`${kind}-${index}`}
          className="relative flex items-center justify-center"
          style={{ width: Math.round(size * 0.9), height: size + 10 }}
          data-testid={`droplet-${kind}`}
        >
          <motion.span
            aria-hidden="true"
            className="absolute inset-x-1.5 inset-y-1.5 rounded-full border-2 border-[#D9A066]/50"
            animate={{ scale: [0.86, 1.1, 0.86], opacity: [0.6, 0.12, 0.6] }}
            transition={{
              duration: 2.3,
              repeat: Infinity,
              ease: "easeInOut",
              delay: index * 0.3,
            }}
          />
          <span className="relative">
            <DropletGlyph size={size} kind={kind} />
          </span>
        </div>
      ))}
    </div>
  );
}

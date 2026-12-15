"use client";

import { LayoutGrid } from "lucide-react";
import { resolveMediaUrl } from "@/lib/assets";

interface StripRingProps {
  src: string | null | undefined;
  ringColor: string;
  className?: string;
  imageClassName?: string;
}

/**
 * Decorative strip photo inside its bound color ring. `alt` is intentionally empty:
 * patient routes must never expose visible or screen-reader text.
 */
export function StripRing({ src, ringColor, className = "", imageClassName = "" }: StripRingProps) {
  const url = resolveMediaUrl(src);
  return (
    <div
      className={`rounded-[26px] p-[7px] ${className}`}
      style={{ backgroundColor: ringColor || "#F3E7CC" }}
      data-testid="strip-ring"
    >
      <div className="overflow-hidden rounded-[20px] bg-ink">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt=""
            draggable={false}
            className={`aspect-[3/2] w-full object-cover ${imageClassName}`}
          />
        ) : (
          <div className="flex aspect-[3/2] w-full items-center justify-center bg-surface text-cream/50">
            <LayoutGrid size={40} strokeWidth={2} aria-hidden="true" />
          </div>
        )}
      </div>
    </div>
  );
}

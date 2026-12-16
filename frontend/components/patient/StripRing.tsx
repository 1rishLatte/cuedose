"use client";

import { LayoutGrid } from "lucide-react";
import { resolveMediaUrl } from "@/lib/assets";

interface StripRingProps {
  src: string | null | undefined;
  ringColor: string;
  className?: string;
  imageClassName?: string;
  /** Fill a flex/aspect-constrained ring instead of fixing the 3:2 image height. */
  fluid?: boolean;
}

/**
 * Decorative strip photo inside its bound color ring. `alt` is intentionally empty:
 * patient routes must never expose visible or screen-reader text.
 */
export function StripRing({
  src,
  ringColor,
  className = "",
  imageClassName = "",
  fluid = false,
}: StripRingProps) {
  const url = resolveMediaUrl(src);
  return (
    <div
      className={`rounded-[26px] p-[7px] ${fluid ? "flex min-h-0 flex-col" : ""} ${className}`}
      style={{ backgroundColor: ringColor || "#F3E7CC" }}
      data-testid="strip-ring"
    >
      <div className={`overflow-hidden rounded-[20px] bg-ink ${fluid ? "min-h-0 flex-1" : ""}`}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt=""
            draggable={false}
            className={`w-full object-cover ${fluid ? "h-full" : "aspect-[3/2]"} ${imageClassName}`}
          />
        ) : (
          <div
            className={`flex w-full items-center justify-center bg-surface text-cream/50 ${
              fluid ? "min-h-0 flex-1" : "aspect-[3/2]"
            }`}
          >
            <LayoutGrid size={40} strokeWidth={2} aria-hidden="true" />
          </div>
        )}
      </div>
    </div>
  );
}

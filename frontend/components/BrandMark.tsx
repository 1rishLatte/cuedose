import Link from "next/link";

export function BrandGlyph({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M16 2.8C11.2 9.5 6.4 14 6.4 19.3a9.6 9.6 0 0 0 19.2 0C25.6 14 20.8 9.5 16 2.8Z"
        fill="#C98B55"
      />
      <path
        d="M11.3 19.6l3.2 3.2 6.3-6.7"
        stroke="#F3E7CC"
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function BrandMark({ showWordmark = true }: { showWordmark?: boolean }) {
  return (
    <Link
      href="/"
      className="inline-flex min-h-[48px] items-center gap-2.5 rounded-2xl pr-2"
      aria-label="CueDose home"
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-[15px] bg-cream">
        <BrandGlyph size={28} />
      </span>
      {showWordmark ? (
        <span className="font-display text-[23px] font-extrabold leading-none tracking-[-0.035em] text-cream">
          Cue<span className="text-bronze">Dose</span>
        </span>
      ) : null}
    </Link>
  );
}

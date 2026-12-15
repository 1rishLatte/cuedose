import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Providers } from "@/components/providers";
import { InstallGuide } from "@/components/shell/InstallGuide";
import "./globals.css";

// Self-hosted variable fonts (no runtime Google Fonts request; works offline / on Pages & Vercel).
const hostGrotesk = localFont({
  src: "./fonts/HostGrotesk-Variable.woff2",
  variable: "--font-host-grotesk",
  weight: "300 800",
  style: "normal",
  display: "swap",
  preload: true,
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const dmSans = localFont({
  src: "./fonts/DMSans-Variable.woff2",
  variable: "--font-dm-sans",
  weight: "100 1000",
  style: "normal",
  display: "swap",
  preload: true,
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

export const metadata: Metadata = {
  title: "CueDose — Right medicine, shown and spoken",
  description:
    "A zero-text, voice-guided medicine companion for patients who cannot read prescriptions. Scan, bind, verify.",
  applicationName: "CueDose",
  manifest: `${basePath}/manifest.webmanifest`,
  appleWebApp: {
    capable: true,
    title: "CueDose",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: `${basePath}/icons/icon-192.png`, sizes: "192x192", type: "image/png" },
      { url: `${basePath}/icons/icon-512.png`, sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: `${basePath}/icons/apple-touch-icon.png`, sizes: "180x180", type: "image/png" }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#18181A",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta name="mobile-web-app-capable" content="yes" />
      </head>
      <body
        className={`${hostGrotesk.variable} ${dmSans.variable} bg-ink font-sans text-cream antialiased`}
      >
        <Providers>
          <div className="relative mx-auto min-h-[100dvh] w-full max-w-md overflow-x-hidden bg-ink">
            {children}
          </div>
          <InstallGuide />
        </Providers>
      </body>
    </html>
  );
}

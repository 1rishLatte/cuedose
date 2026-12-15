import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: "#18181A",
        surface: "#222225",
        cream: "#F3E7CC",
        emerald: "#22C55E",
        amber: "#F59E0B",
        // Bronze accent scheme (replaces orange/coral brand accents).
        bronze: {
          DEFAULT: "#D9A066", // light bronze: text/icons on Soft Black; fills with ink text
          soft: "#EBCBA2",
          fill: "#C98B55", // droplets, strips rings
          deep: "#8A5728", // bronze text/icons on Butter Cream
          dark: "#3F2A18",
        },
      },
      fontFamily: {
        // Body: DM Sans (self-hosted variable). Headers/display: Host Grotesk.
        sans: [
          "var(--font-dm-sans)",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "sans-serif",
        ],
        display: [
          "var(--font-host-grotesk)",
          "var(--font-dm-sans)",
          "ui-sans-serif",
          "system-ui",
          "sans-serif",
        ],
      },
      boxShadow: {
        tactile: "0 10px 0 0 rgba(0,0,0,0.28)",
        card: "0 18px 40px 0 rgba(0,0,0,0.35)",
      },
    },
  },
  plugins: [],
};

export default config;

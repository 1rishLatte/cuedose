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
        coral: "#FF5A36",
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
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

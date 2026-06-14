import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // NEXUS terminal palette — single amber accent
        nexus: {
          bg: "#070a0f",
          surface: "#0d1117",
          border: "#1a2332",
          accent: "#f59e0b",
          "accent-dim": "#92400e",
          fg: "#e2e8f0",
          muted: "#64748b",
          success: "#10b981",
          danger: "#ef4444",
          warn: "#f59e0b",
        },
      },
      backgroundImage: {
        "gradient-radial": "radial-gradient(var(--tw-gradient-stops))",
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "Fira Code", "ui-monospace", "monospace"],
      },
      borderColor: {
        DEFAULT: "#1a2332",
      },
    },
  },
  plugins: [],
};

export default config;

import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0f1620",
        panel: "#151e2b",
        raised: "#1b2635",
        line: "#27344a",
        ink: "#e7ebf1",
        mute: "#8b98ad",
        amber: "#e0b04a",
        up: "#3fb68b",
        down: "#e5604d",
        warn: "#e0a13a",
      },
      fontFamily: {
        sans: ['"IBM Plex Sans Arabic"', "Tahoma", "system-ui", "sans-serif"],
        num: ['"IBM Plex Sans"', "ui-sans-serif", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
export default config;

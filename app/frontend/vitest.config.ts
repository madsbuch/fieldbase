/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Vitest config for the frontend. Uses happy-dom for a lightweight DOM env;
 * the existing vite plugin is reused so JSX/TS works without extra config.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "happy-dom",
    globals: true,
    include: ["src/**/__tests__/**/*.{test,spec}.{ts,tsx}"],
  },
});

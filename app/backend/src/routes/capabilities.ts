/**
 * GET /api/capabilities — the frontend reads this on boot to decide which
 * affordances to render (e.g. hide "Invite user" on desktop, hide "Connect
 * Claude via OAuth" on SQLite). Public so the login screen can show the
 * right login affordances before any auth happens.
 */
import { Elysia } from "elysia";
import { capabilities, mode } from "../config.ts";

export const capabilityRoutes = new Elysia().get("/api/capabilities", () => ({
  mode,
  capabilities,
}));

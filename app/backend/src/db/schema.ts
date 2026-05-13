/**
 * Dialect-neutral re-export of the active schema. At module load we pick the
 * dialect from whatever config is resolvable right now (env > file). If
 * nothing is configured, we fall back based on deployment so module imports
 * still succeed — no service actually runs queries until the DB is ready.
 *
 * Changing dialect at runtime requires a process restart (the Tauri shell
 * handles this automatically after /api/setup writes the config file).
 */
import { mode, resolveDatabaseConfig } from "../config.ts";
import * as pgSchema from "./schema.pg.ts";
import * as sqliteSchema from "./schema.sqlite.ts";

const configured = resolveDatabaseConfig();
const dialect: "postgres" | "sqlite" =
  configured?.dialect ?? (mode.deployment === "desktop" ? "sqlite" : "postgres");

export const schema = dialect === "postgres" ? pgSchema : sqliteSchema;
export const activeDialect = dialect;

export const {
  userPreferences,
  profile,
  changeRequests,
  evidenceCatalog,
  evidenceChunks,
  changeRequestEvidence,
  mcpTokens,
  gates,
  codingRules,
  changeRequestGateResults,
  gateRuns,
  workspaceSettings,
  qualityAssessments,
  qualityAssessmentMessages,
  ruleViolations,
  entityMeta,
  enrichmentRules,
  enrichmentRuns,
  tokenProviders,
  agenticLoops,
  agenticLoopRuns,
  agenticLoopMessages,
  chatSessions,
  chatMessages,
  oauthClients,
  oauthAuthCodes,
} = schema as typeof pgSchema;

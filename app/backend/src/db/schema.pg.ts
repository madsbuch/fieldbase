/**
 * Postgres schema. Mirrored by schema.sqlite.ts — when adding a table or column,
 * change both files in lockstep. The shapes are deliberately structural so
 * service code can use Drizzle's query builder uniformly.
 */
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { config } from "../config.ts";

// pgvector custom type — dimensions configured via env.
const vector = customType<{ data: number[]; driverParam: string }>({
  dataType() {
    return `vector(${config.models.embeddingDimensions})`;
  },
  toDriver(value: number[]) {
    return `[${value.join(",")}]`;
  },
  fromDriver(value: unknown): number[] {
    if (typeof value === "string") {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(Number);
    }
    if (Array.isArray(value)) return value.map(Number);
    return [];
  },
});

const id = () => bigint({ mode: "number" }).primaryKey().generatedByDefaultAsIdentity();
const ts = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" }).defaultNow().notNull();

export const proposedByKindEnum = pgEnum("proposed_by_kind", ["human", "agent"]);

export const userPreferences = pgTable("UserPreferences", {
  id: id(),
  userId: text("user_id").notNull(),
  preferenceKey: text("preference_key").notNull(),
  preferenceValue: jsonb("preference_value").notNull(),
  updatedAt: ts("updated_at"),
}, (t) => [unique().on(t.userId, t.preferenceKey)]);

export const profile = pgTable("Profile", {
  id: id(),
  createdAt: ts("created_at"),
  userId: text("user_id"),
  name: text(),
  role: text().default("collaborator").notNull(),
}, (t) => [
  index("idx_profile_user_id").on(t.userId),
  check("Profile_role_check", sql`role = ANY (ARRAY['admin'::text, 'collaborator'::text])`),
]);

export const changeRequests = pgTable("ChangeRequests", {
  id: id(),
  createdAt: ts("created_at"),
  payload: jsonb(),
  proposedByProfileId: bigint("proposed_by_profile_id", { mode: "number" }),
  acceptedByProfileId: bigint("accepted_by_profile_id", { mode: "number" }),
  comment: text(),
  status: text().default("pending"),
  rowId: bigint("row_id", { mode: "number" }),
  table: text(),
  proposedByKind: proposedByKindEnum("proposed_by_kind").default("human").notNull(),
}, (t) => [
  foreignKey({ columns: [t.proposedByProfileId], foreignColumns: [profile.id] }),
  foreignKey({ columns: [t.acceptedByProfileId], foreignColumns: [profile.id] }),
  index("idx_change_requests_status").on(t.status),
  index("idx_change_requests_table_row").on(t.table, t.rowId),
]);

export const evidenceCatalog = pgTable("EvidenceCatalog", {
  id: id(),
  title: text().notNull(),
  url: text(),
  createdAt: ts("created_at"),
  source: text().default("web").notNull(),
  sourceMetadata: jsonb("source_metadata"),
  pdfStoragePath: text("pdf_storage_path"),
  pdfStatus: text("pdf_status").default("none").notNull(),
  pdfError: text("pdf_error"),
  contentHash: text("content_hash"),
  embeddingStatus: text("embedding_status").default("none").notNull(),
});

export const evidenceChunks = pgTable("EvidenceChunks", {
  id: id(),
  evidenceId: bigint("evidence_id", { mode: "number" }).notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  content: text().notNull(),
  embedding: vector("embedding").notNull(),
  tokenCount: integer("token_count").notNull(),
  pageNumbers: jsonb("page_numbers").$type<number[]>(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.evidenceId], foreignColumns: [evidenceCatalog.id] }).onDelete("cascade"),
  unique().on(t.evidenceId, t.chunkIndex),
  index("idx_evidence_chunks_evidence_id").on(t.evidenceId),
]);

export const changeRequestEvidence = pgTable("ChangeRequestEvidence", {
  id: id(),
  changeRequestId: bigint("change_request_id", { mode: "number" }).notNull(),
  evidenceId: bigint("evidence_id", { mode: "number" }).notNull(),
  comment: text(),
  fieldJustifications: jsonb("field_justifications").$type<Record<string, string>>(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.changeRequestId], foreignColumns: [changeRequests.id] }),
  foreignKey({ columns: [t.evidenceId], foreignColumns: [evidenceCatalog.id] }),
  index("idx_cre_cr_id").on(t.changeRequestId),
  index("idx_cre_ev_id").on(t.evidenceId),
]);

export const mcpTokens = pgTable("McpTokens", {
  id: id(),
  userId: text("user_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  name: text().notNull(),
  createdAt: ts("created_at"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
  revoked: boolean().default(false).notNull(),
}, (t) => [
  index("idx_mcp_tokens_hash").on(t.tokenHash).where(sql`(revoked = false)`),
  index("idx_mcp_tokens_user_id").on(t.userId),
  unique().on(t.tokenHash),
]);

export const gates = pgTable("Gates", {
  id: id(),
  createdAt: ts("created_at"),
  description: text().notNull(),
  tables: jsonb().$type<string[]>(),
});

export const codingRules = pgTable("CodingRules", {
  id: id(),
  createdAt: ts("created_at"),
  description: text().notNull(),
});

export const changeRequestGateResults = pgTable("ChangeRequestGateResults", {
  id: id(),
  changeRequestId: bigint("change_request_id", { mode: "number" }).notNull(),
  gateId: bigint("gate_id", { mode: "number" }).notNull(),
  status: text().notNull(),
  explanation: text().notNull(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.changeRequestId], foreignColumns: [changeRequests.id] }),
  foreignKey({ columns: [t.gateId], foreignColumns: [gates.id] }),
  unique().on(t.changeRequestId, t.gateId),
  check("crgr_status", sql`status = ANY (ARRAY['passed'::text, 'failed'::text, 'not_applicable'::text])`),
]);

export const gateRuns = pgTable("GateRuns", {
  id: id(),
  changeRequestId: bigint("change_request_id", { mode: "number" }).notNull(),
  gateId: bigint("gate_id", { mode: "number" }),
  model: text().notNull(),
  messages: jsonb().notNull(),
  response: jsonb(),
  promptTokens: bigint("prompt_tokens", { mode: "number" }),
  completionTokens: bigint("completion_tokens", { mode: "number" }),
  totalTokens: bigint("total_tokens", { mode: "number" }),
  durationMs: bigint("duration_ms", { mode: "number" }),
  error: text(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.changeRequestId], foreignColumns: [changeRequests.id] }),
  foreignKey({ columns: [t.gateId], foreignColumns: [gates.id] }),
  index("idx_gate_runs_cr_id").on(t.changeRequestId),
]);

export const workspaceSettings = pgTable("WorkspaceSettings", {
  key: text().primaryKey().notNull(),
  value: jsonb().notNull(),
  updatedAt: ts("updated_at"),
});

export const qualityAssessments = pgTable("QualityAssessments", {
  id: id(),
  tableName: text("table_name").notNull(),
  rowId: bigint("row_id", { mode: "number" }).notNull(),
  status: text().notNull(),
  summary: text(),
  details: jsonb(),
  messages: jsonb(),
  response: jsonb(),
  model: text().notNull(),
  promptTokens: bigint("prompt_tokens", { mode: "number" }),
  completionTokens: bigint("completion_tokens", { mode: "number" }),
  totalTokens: bigint("total_tokens", { mode: "number" }),
  durationMs: bigint("duration_ms", { mode: "number" }),
  error: text(),
  createdAt: ts("created_at"),
}, (t) => [
  index("idx_qa_entity").on(t.tableName, t.rowId),
  check("qa_status", sql`status = ANY (ARRAY['running'::text, 'passed'::text, 'issues_found'::text, 'error'::text])`),
]);

export const qualityAssessmentMessages = pgTable("QualityAssessmentMessages", {
  id: id(),
  qualityAssessmentId: bigint("quality_assessment_id", { mode: "number" }).notNull(),
  role: text().notNull(),
  content: text(),
  toolCalls: jsonb("tool_calls"),
  toolCallId: text("tool_call_id"),
  name: text(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.qualityAssessmentId], foreignColumns: [qualityAssessments.id] }),
  index("idx_qam_assessment_id").on(t.qualityAssessmentId),
  check("qam_role", sql`role = ANY (ARRAY['system'::text, 'user'::text, 'assistant'::text, 'tool'::text])`),
]);

export const ruleViolations = pgTable("RuleViolations", {
  id: id(),
  qualityAssessmentId: bigint("quality_assessment_id", { mode: "number" }).notNull(),
  codingRuleId: bigint("coding_rule_id", { mode: "number" }).notNull(),
  tableName: text("table_name").notNull(),
  rowId: bigint("row_id", { mode: "number" }).notNull(),
  field: text().notNull(),
  severity: text().notNull(),
  message: text().notNull(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.qualityAssessmentId], foreignColumns: [qualityAssessments.id] }),
  foreignKey({ columns: [t.codingRuleId], foreignColumns: [codingRules.id] }),
  index("idx_rv_coding_rule_id").on(t.codingRuleId),
  index("idx_rv_assessment_id").on(t.qualityAssessmentId),
  index("idx_rv_entity").on(t.tableName, t.rowId),
  check("rv_severity", sql`severity = ANY (ARRAY['error'::text, 'warning'::text, 'info'::text])`),
]);

export const entityMeta = pgTable("EntityMeta", {
  tableName: text("table_name").primaryKey().notNull(),
  schemaName: text("schema_name").default(config.schemas.dataSchema).notNull(),
  displayColumn: text("display_column").notNull(),
});

export const enrichmentRules = pgTable("EnrichmentRules", {
  id: id(),
  createdAt: ts("created_at"),
  name: text().notNull(),
  description: text().notNull(),
  tableName: text("table_name").notNull(),
  condition: text(),
  script: text().notNull(),
  enabled: boolean().default(true).notNull(),
});

export const enrichmentRuns = pgTable("EnrichmentRuns", {
  id: id(),
  enrichmentRuleId: bigint("enrichment_rule_id", { mode: "number" }).notNull(),
  status: text().notNull(),
  startedAt: ts("started_at"),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
  totalRows: integer("total_rows").default(0).notNull(),
  enrichedCount: integer("enriched_count").default(0).notNull(),
  skippedCount: integer("skipped_count").default(0).notNull(),
  errorCount: integer("error_count").default(0).notNull(),
  errors: jsonb(),
  logs: jsonb(),
}, (t) => [
  foreignKey({ columns: [t.enrichmentRuleId], foreignColumns: [enrichmentRules.id] }),
  index("idx_er_rule_id").on(t.enrichmentRuleId),
  check("er_status", sql`status = ANY (ARRAY['running'::text, 'completed'::text, 'failed'::text])`),
]);

export const tokenProviders = pgTable("TokenProviders", {
  id: id(),
  name: text().notNull(),
  kind: text().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull(),
  defaultModel: text("default_model"),
  enabled: boolean().default(true).notNull(),
  isDefault: boolean("is_default").default(false).notNull(),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
}, (t) => [
  unique("token_providers_name_unique").on(t.name),
]);

export const agenticLoops = pgTable("AgenticLoops", {
  id: id(),
  name: text().notNull(),
  description: text(),
  systemMessage: text("system_message").notNull(),
  userMessage: text("user_message").notNull(),
  model: text().notNull(),
  tokenProviderId: bigint("token_provider_id", { mode: "number" }),
  allowedTools: jsonb("allowed_tools").$type<string[]>().notNull(),
  maxIterations: integer("max_iterations").default(100).notNull(),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
}, (t) => [
  foreignKey({ columns: [t.tokenProviderId], foreignColumns: [tokenProviders.id] }).onDelete("set null"),
]);

export const agenticLoopRuns = pgTable("AgenticLoopRuns", {
  id: id(),
  agenticLoopId: bigint("agentic_loop_id", { mode: "number" }).notNull(),
  initiatedByUserId: text("initiated_by_user_id"),
  initiatedByEmail: text("initiated_by_email"),
  status: text().notNull(),
  stopReason: text("stop_reason"),
  iterations: integer().default(0).notNull(),
  promptTokens: bigint("prompt_tokens", { mode: "number" }),
  completionTokens: bigint("completion_tokens", { mode: "number" }),
  totalTokens: bigint("total_tokens", { mode: "number" }),
  durationMs: bigint("duration_ms", { mode: "number" }),
  error: text(),
  cancelRequested: boolean("cancel_requested").default(false).notNull(),
  autoContinue: boolean("auto_continue").default(false).notNull(),
  startedAt: ts("started_at"),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
}, (t) => [
  foreignKey({ columns: [t.agenticLoopId], foreignColumns: [agenticLoops.id] }).onDelete("cascade"),
  index("idx_alr_loop_id").on(t.agenticLoopId),
  check("alr_status", sql`status = ANY (ARRAY['running'::text, 'completed'::text, 'stopped'::text, 'error'::text])`),
]);

export const agenticLoopMessages = pgTable("AgenticLoopMessages", {
  id: id(),
  agenticLoopRunId: bigint("agentic_loop_run_id", { mode: "number" }).notNull(),
  role: text().notNull(),
  content: text(),
  toolCalls: jsonb("tool_calls"),
  toolCallId: text("tool_call_id"),
  name: text(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.agenticLoopRunId], foreignColumns: [agenticLoopRuns.id] }).onDelete("cascade"),
  index("idx_alm_run_id").on(t.agenticLoopRunId),
  check("alm_role", sql`role = ANY (ARRAY['system'::text, 'user'::text, 'assistant'::text, 'tool'::text])`),
]);

export const chatSessions = pgTable("ChatSessions", {
  id: id(),
  title: text().notNull(),
  model: text().notNull(),
  tokenProviderId: bigint("token_provider_id", { mode: "number" }),
  initiatedByUserId: text("initiated_by_user_id"),
  initiatedByEmail: text("initiated_by_email"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
  lastMessageAt: ts("last_message_at"),
}, (t) => [
  foreignKey({ columns: [t.tokenProviderId], foreignColumns: [tokenProviders.id] }).onDelete("set null"),
  index("idx_chat_sessions_last_message").on(t.lastMessageAt),
]);

export const chatMessages = pgTable("ChatMessages", {
  id: id(),
  chatSessionId: bigint("chat_session_id", { mode: "number" }).notNull(),
  role: text().notNull(),
  content: text(),
  toolCalls: jsonb("tool_calls"),
  toolCallId: text("tool_call_id"),
  name: text(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.chatSessionId], foreignColumns: [chatSessions.id] }).onDelete("cascade"),
  index("idx_chat_messages_session_id").on(t.chatSessionId),
  check("chat_message_role", sql`role = ANY (ARRAY['system'::text, 'user'::text, 'assistant'::text, 'tool'::text])`),
]);

export const oauthClients = pgTable("OAuthClients", {
  clientId: text("client_id").primaryKey().notNull(),
  clientSecret: text("client_secret"),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  clientName: text("client_name"),
  createdAt: ts("created_at"),
});

export const oauthAuthCodes = pgTable("OAuthAuthCodes", {
  code: text().primaryKey().notNull(),
  clientId: text("client_id").notNull(),
  mcpToken: text("mcp_token").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  codeChallengeMethod: text("code_challenge_method").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  createdAt: ts("created_at"),
}, (t) => [
  foreignKey({ columns: [t.clientId], foreignColumns: [oauthClients.clientId] }),
  index("idx_oauth_codes_expires").on(t.expiresAt),
]);

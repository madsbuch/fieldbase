/**
 * SQLite schema. Mirror of schema.pg.ts — keep columns/names in lockstep.
 *
 * Mapping conventions:
 *   bigint identity   → integer().primaryKey({ autoIncrement: true })
 *   timestamp tz str  → text storing ISO-8601 strings
 *   jsonb             → text({ mode: "json" })
 *   pgvector          → text (JSON array) + sqlite-vec virtual table for ANN
 *   pg enum / check   → text + check() constraint
 */
import {
  blob,
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  unique,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

const id = () => integer().primaryKey({ autoIncrement: true });
const tsCol = (name: string) =>
  text(name).notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`);

export const userPreferences = sqliteTable("UserPreferences", {
  id: id(),
  userId: text("user_id").notNull(),
  preferenceKey: text("preference_key").notNull(),
  preferenceValue: text("preference_value", { mode: "json" }).notNull(),
  updatedAt: tsCol("updated_at"),
}, (t) => [unique().on(t.userId, t.preferenceKey)]);

export const profile = sqliteTable("Profile", {
  id: id(),
  createdAt: tsCol("created_at"),
  userId: text("user_id"),
  name: text(),
  role: text().default("collaborator").notNull(),
}, (t) => [
  index("idx_profile_user_id").on(t.userId),
  check("Profile_role_check", sql`${t.role} IN ('admin', 'collaborator')`),
]);

export const changeRequests = sqliteTable("ChangeRequests", {
  id: id(),
  createdAt: tsCol("created_at"),
  payload: text({ mode: "json" }),
  proposedByProfileId: integer("proposed_by_profile_id"),
  acceptedByProfileId: integer("accepted_by_profile_id"),
  comment: text(),
  status: text().default("pending"),
  rowId: integer("row_id"),
  table: text(),
  proposedByKind: text("proposed_by_kind").default("human").notNull(),
}, (t) => [
  foreignKey({ columns: [t.proposedByProfileId], foreignColumns: [profile.id] }),
  foreignKey({ columns: [t.acceptedByProfileId], foreignColumns: [profile.id] }),
  index("idx_change_requests_status").on(t.status),
  index("idx_change_requests_table_row").on(t.table, t.rowId),
  check("cr_proposed_by_kind", sql`${t.proposedByKind} IN ('human', 'agent')`),
]);

export const evidenceCatalog = sqliteTable("EvidenceCatalog", {
  id: id(),
  title: text().notNull(),
  url: text(),
  createdAt: tsCol("created_at"),
  source: text().default("web").notNull(),
  sourceMetadata: text("source_metadata", { mode: "json" }),
  pdfStoragePath: text("pdf_storage_path"),
  pdfStatus: text("pdf_status").default("none").notNull(),
  pdfError: text("pdf_error"),
  contentHash: text("content_hash"),
  embeddingStatus: text("embedding_status").default("none").notNull(),
});

export const evidenceChunks = sqliteTable("EvidenceChunks", {
  id: id(),
  evidenceId: integer("evidence_id").notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  content: text().notNull(),
  // Stored as float32 little-endian blob to match sqlite-vec's vec0 expectations.
  // Service layer converts to/from number[] via Float32Array.
  embedding: blob("embedding", { mode: "buffer" }).notNull(),
  tokenCount: integer("token_count").notNull(),
  pageNumbers: text("page_numbers", { mode: "json" }).$type<number[]>(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.evidenceId], foreignColumns: [evidenceCatalog.id] }).onDelete("cascade"),
  unique().on(t.evidenceId, t.chunkIndex),
  index("idx_evidence_chunks_evidence_id").on(t.evidenceId),
]);

export const changeRequestEvidence = sqliteTable("ChangeRequestEvidence", {
  id: id(),
  changeRequestId: integer("change_request_id").notNull(),
  evidenceId: integer("evidence_id").notNull(),
  comment: text(),
  fieldJustifications: text("field_justifications", { mode: "json" }).$type<Record<string, string>>(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.changeRequestId], foreignColumns: [changeRequests.id] }),
  foreignKey({ columns: [t.evidenceId], foreignColumns: [evidenceCatalog.id] }),
  index("idx_cre_cr_id").on(t.changeRequestId),
  index("idx_cre_ev_id").on(t.evidenceId),
]);

export const mcpTokens = sqliteTable("McpTokens", {
  id: id(),
  userId: text("user_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  name: text().notNull(),
  createdAt: tsCol("created_at"),
  lastUsedAt: text("last_used_at"),
  revoked: integer({ mode: "boolean" }).default(false).notNull(),
}, (t) => [
  index("idx_mcp_tokens_hash").on(t.tokenHash),
  index("idx_mcp_tokens_user_id").on(t.userId),
  unique().on(t.tokenHash),
]);

export const gates = sqliteTable("Gates", {
  id: id(),
  createdAt: tsCol("created_at"),
  description: text().notNull(),
  tables: text({ mode: "json" }).$type<string[]>(),
});

export const codingRules = sqliteTable("CodingRules", {
  id: id(),
  createdAt: tsCol("created_at"),
  description: text().notNull(),
});

export const changeRequestGateResults = sqliteTable("ChangeRequestGateResults", {
  id: id(),
  changeRequestId: integer("change_request_id").notNull(),
  gateId: integer("gate_id").notNull(),
  status: text().notNull(),
  explanation: text().notNull(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.changeRequestId], foreignColumns: [changeRequests.id] }),
  foreignKey({ columns: [t.gateId], foreignColumns: [gates.id] }),
  unique().on(t.changeRequestId, t.gateId),
  check("crgr_status", sql`${t.status} IN ('passed', 'failed', 'not_applicable')`),
]);

export const gateRuns = sqliteTable("GateRuns", {
  id: id(),
  changeRequestId: integer("change_request_id").notNull(),
  gateId: integer("gate_id"),
  model: text().notNull(),
  messages: text({ mode: "json" }).notNull(),
  response: text({ mode: "json" }),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  totalTokens: integer("total_tokens"),
  durationMs: integer("duration_ms"),
  error: text(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.changeRequestId], foreignColumns: [changeRequests.id] }),
  foreignKey({ columns: [t.gateId], foreignColumns: [gates.id] }),
  index("idx_gate_runs_cr_id").on(t.changeRequestId),
]);

export const workspaceSettings = sqliteTable("WorkspaceSettings", {
  key: text().primaryKey().notNull(),
  value: text({ mode: "json" }).notNull(),
  updatedAt: tsCol("updated_at"),
});

export const qualityAssessments = sqliteTable("QualityAssessments", {
  id: id(),
  tableName: text("table_name").notNull(),
  rowId: integer("row_id").notNull(),
  status: text().notNull(),
  summary: text(),
  details: text({ mode: "json" }),
  messages: text({ mode: "json" }),
  response: text({ mode: "json" }),
  model: text().notNull(),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  totalTokens: integer("total_tokens"),
  durationMs: integer("duration_ms"),
  error: text(),
  createdAt: tsCol("created_at"),
}, (t) => [
  index("idx_qa_entity").on(t.tableName, t.rowId),
  check("qa_status", sql`${t.status} IN ('running', 'passed', 'issues_found', 'error')`),
]);

export const qualityAssessmentMessages = sqliteTable("QualityAssessmentMessages", {
  id: id(),
  qualityAssessmentId: integer("quality_assessment_id").notNull(),
  role: text().notNull(),
  content: text(),
  toolCalls: text("tool_calls", { mode: "json" }),
  toolCallId: text("tool_call_id"),
  name: text(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.qualityAssessmentId], foreignColumns: [qualityAssessments.id] }),
  index("idx_qam_assessment_id").on(t.qualityAssessmentId),
  check("qam_role", sql`${t.role} IN ('system', 'user', 'assistant', 'tool')`),
]);

export const ruleViolations = sqliteTable("RuleViolations", {
  id: id(),
  qualityAssessmentId: integer("quality_assessment_id").notNull(),
  codingRuleId: integer("coding_rule_id").notNull(),
  tableName: text("table_name").notNull(),
  rowId: integer("row_id").notNull(),
  field: text().notNull(),
  severity: text().notNull(),
  message: text().notNull(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.qualityAssessmentId], foreignColumns: [qualityAssessments.id] }),
  foreignKey({ columns: [t.codingRuleId], foreignColumns: [codingRules.id] }),
  index("idx_rv_coding_rule_id").on(t.codingRuleId),
  index("idx_rv_assessment_id").on(t.qualityAssessmentId),
  index("idx_rv_entity").on(t.tableName, t.rowId),
  check("rv_severity", sql`${t.severity} IN ('error', 'warning', 'info')`),
]);

export const entityMeta = sqliteTable("EntityMeta", {
  tableName: text("table_name").primaryKey().notNull(),
  schemaName: text("schema_name").default("workspace").notNull(),
  displayColumn: text("display_column").notNull(),
});

export const enrichmentRules = sqliteTable("EnrichmentRules", {
  id: id(),
  createdAt: tsCol("created_at"),
  name: text().notNull(),
  description: text().notNull(),
  tableName: text("table_name").notNull(),
  condition: text(),
  script: text().notNull(),
  enabled: integer({ mode: "boolean" }).default(true).notNull(),
});

export const enrichmentRuns = sqliteTable("EnrichmentRuns", {
  id: id(),
  enrichmentRuleId: integer("enrichment_rule_id").notNull(),
  status: text().notNull(),
  startedAt: tsCol("started_at"),
  finishedAt: text("finished_at"),
  totalRows: integer("total_rows").default(0).notNull(),
  enrichedCount: integer("enriched_count").default(0).notNull(),
  skippedCount: integer("skipped_count").default(0).notNull(),
  errorCount: integer("error_count").default(0).notNull(),
  errors: text({ mode: "json" }),
  logs: text({ mode: "json" }),
}, (t) => [
  foreignKey({ columns: [t.enrichmentRuleId], foreignColumns: [enrichmentRules.id] }),
  index("idx_er_rule_id").on(t.enrichmentRuleId),
  check("er_status", sql`${t.status} IN ('running', 'completed', 'failed')`),
]);

export const tokenProviders = sqliteTable("TokenProviders", {
  id: id(),
  name: text().notNull(),
  kind: text().notNull(),
  config: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
  defaultModel: text("default_model"),
  enabled: integer({ mode: "boolean" }).default(true).notNull(),
  isDefault: integer("is_default", { mode: "boolean" }).default(false).notNull(),
  createdAt: tsCol("created_at"),
  updatedAt: tsCol("updated_at"),
}, (t) => [
  unique("token_providers_name_unique").on(t.name),
]);

export const agenticLoops = sqliteTable("AgenticLoops", {
  id: id(),
  name: text().notNull(),
  description: text(),
  systemMessage: text("system_message").notNull(),
  userMessage: text("user_message").notNull(),
  model: text().notNull(),
  tokenProviderId: integer("token_provider_id"),
  allowedTools: text("allowed_tools", { mode: "json" }).$type<string[]>().notNull(),
  maxIterations: integer("max_iterations").default(100).notNull(),
  createdAt: tsCol("created_at"),
  updatedAt: tsCol("updated_at"),
}, (t) => [
  foreignKey({ columns: [t.tokenProviderId], foreignColumns: [tokenProviders.id] }).onDelete("set null"),
]);

export const agenticLoopRuns = sqliteTable("AgenticLoopRuns", {
  id: id(),
  agenticLoopId: integer("agentic_loop_id").notNull(),
  initiatedByUserId: text("initiated_by_user_id"),
  initiatedByEmail: text("initiated_by_email"),
  status: text().notNull(),
  stopReason: text("stop_reason"),
  iterations: integer().default(0).notNull(),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  totalTokens: integer("total_tokens"),
  durationMs: integer("duration_ms"),
  error: text(),
  cancelRequested: integer("cancel_requested", { mode: "boolean" }).default(false).notNull(),
  autoContinue: integer("auto_continue", { mode: "boolean" }).default(false).notNull(),
  startedAt: tsCol("started_at"),
  finishedAt: text("finished_at"),
}, (t) => [
  foreignKey({ columns: [t.agenticLoopId], foreignColumns: [agenticLoops.id] }).onDelete("cascade"),
  index("idx_alr_loop_id").on(t.agenticLoopId),
  check("alr_status", sql`${t.status} IN ('running', 'completed', 'stopped', 'error')`),
]);

export const agenticLoopMessages = sqliteTable("AgenticLoopMessages", {
  id: id(),
  agenticLoopRunId: integer("agentic_loop_run_id").notNull(),
  role: text().notNull(),
  content: text(),
  toolCalls: text("tool_calls", { mode: "json" }),
  toolCallId: text("tool_call_id"),
  name: text(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.agenticLoopRunId], foreignColumns: [agenticLoopRuns.id] }).onDelete("cascade"),
  index("idx_alm_run_id").on(t.agenticLoopRunId),
  check("alm_role", sql`${t.role} IN ('system', 'user', 'assistant', 'tool')`),
]);

export const chatSessions = sqliteTable("ChatSessions", {
  id: id(),
  title: text().notNull(),
  model: text().notNull(),
  tokenProviderId: integer("token_provider_id"),
  initiatedByUserId: text("initiated_by_user_id"),
  initiatedByEmail: text("initiated_by_email"),
  createdAt: tsCol("created_at"),
  updatedAt: tsCol("updated_at"),
  lastMessageAt: tsCol("last_message_at"),
}, (t) => [
  foreignKey({ columns: [t.tokenProviderId], foreignColumns: [tokenProviders.id] }).onDelete("set null"),
  index("idx_chat_sessions_last_message").on(t.lastMessageAt),
]);

export const chatMessages = sqliteTable("ChatMessages", {
  id: id(),
  chatSessionId: integer("chat_session_id").notNull(),
  role: text().notNull(),
  content: text(),
  toolCalls: text("tool_calls", { mode: "json" }),
  toolCallId: text("tool_call_id"),
  name: text(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.chatSessionId], foreignColumns: [chatSessions.id] }).onDelete("cascade"),
  index("idx_chat_messages_session_id").on(t.chatSessionId),
  check("chat_message_role", sql`${t.role} IN ('system', 'user', 'assistant', 'tool')`),
]);

export const oauthClients = sqliteTable("OAuthClients", {
  clientId: text("client_id").primaryKey().notNull(),
  clientSecret: text("client_secret"),
  redirectUris: text("redirect_uris", { mode: "json" }).$type<string[]>().notNull(),
  clientName: text("client_name"),
  createdAt: tsCol("created_at"),
});

export const oauthAuthCodes = sqliteTable("OAuthAuthCodes", {
  code: text().primaryKey().notNull(),
  clientId: text("client_id").notNull(),
  mcpToken: text("mcp_token").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  codeChallengeMethod: text("code_challenge_method").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: tsCol("created_at"),
}, (t) => [
  foreignKey({ columns: [t.clientId], foreignColumns: [oauthClients.clientId] }),
  index("idx_oauth_codes_expires").on(t.expiresAt),
]);

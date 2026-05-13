CREATE TABLE `AgenticLoopMessages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agentic_loop_run_id` integer NOT NULL,
	`role` text NOT NULL,
	`content` text,
	`tool_calls` text,
	`tool_call_id` text,
	`name` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`agentic_loop_run_id`) REFERENCES `AgenticLoopRuns`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "alm_role" CHECK("AgenticLoopMessages"."role" IN ('system', 'user', 'assistant', 'tool'))
);
--> statement-breakpoint
CREATE INDEX `idx_alm_run_id` ON `AgenticLoopMessages` (`agentic_loop_run_id`);--> statement-breakpoint
CREATE TABLE `AgenticLoopRuns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agentic_loop_id` integer NOT NULL,
	`initiated_by_user_id` text,
	`initiated_by_email` text,
	`status` text NOT NULL,
	`stop_reason` text,
	`iterations` integer DEFAULT 0 NOT NULL,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`total_tokens` integer,
	`duration_ms` integer,
	`error` text,
	`cancel_requested` integer DEFAULT false NOT NULL,
	`auto_continue` integer DEFAULT false NOT NULL,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`agentic_loop_id`) REFERENCES `AgenticLoops`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "alr_status" CHECK("AgenticLoopRuns"."status" IN ('running', 'completed', 'stopped', 'error'))
);
--> statement-breakpoint
CREATE INDEX `idx_alr_loop_id` ON `AgenticLoopRuns` (`agentic_loop_id`);--> statement-breakpoint
CREATE TABLE `AgenticLoops` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`system_message` text NOT NULL,
	`user_message` text NOT NULL,
	`model` text DEFAULT 'gpt-5.4' NOT NULL,
	`allowed_tools` text NOT NULL,
	`max_iterations` integer DEFAULT 100 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ChangeRequestEvidence` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`change_request_id` integer NOT NULL,
	`evidence_id` integer NOT NULL,
	`comment` text,
	`field_justifications` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`change_request_id`) REFERENCES `ChangeRequests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`evidence_id`) REFERENCES `EvidenceCatalog`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_cre_cr_id` ON `ChangeRequestEvidence` (`change_request_id`);--> statement-breakpoint
CREATE INDEX `idx_cre_ev_id` ON `ChangeRequestEvidence` (`evidence_id`);--> statement-breakpoint
CREATE TABLE `ChangeRequestGateResults` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`change_request_id` integer NOT NULL,
	`gate_id` integer NOT NULL,
	`status` text NOT NULL,
	`explanation` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`change_request_id`) REFERENCES `ChangeRequests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`gate_id`) REFERENCES `Gates`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "crgr_status" CHECK("ChangeRequestGateResults"."status" IN ('passed', 'failed', 'not_applicable'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ChangeRequestGateResults_change_request_id_gate_id_unique` ON `ChangeRequestGateResults` (`change_request_id`,`gate_id`);--> statement-breakpoint
CREATE TABLE `ChangeRequests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`payload` text,
	`proposed_by_profile_id` integer,
	`accepted_by_profile_id` integer,
	`comment` text,
	`status` text DEFAULT 'pending',
	`row_id` integer,
	`table` text,
	`proposed_by_kind` text DEFAULT 'human' NOT NULL,
	FOREIGN KEY (`proposed_by_profile_id`) REFERENCES `Profile`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_by_profile_id`) REFERENCES `Profile`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "cr_proposed_by_kind" CHECK("ChangeRequests"."proposed_by_kind" IN ('human', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `idx_change_requests_status` ON `ChangeRequests` (`status`);--> statement-breakpoint
CREATE INDEX `idx_change_requests_table_row` ON `ChangeRequests` (`table`,`row_id`);--> statement-breakpoint
CREATE TABLE `CodingRules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`description` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `EnrichmentRules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`table_name` text NOT NULL,
	`condition` text,
	`script` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE `EnrichmentRuns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`enrichment_rule_id` integer NOT NULL,
	`status` text NOT NULL,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	`total_rows` integer DEFAULT 0 NOT NULL,
	`enriched_count` integer DEFAULT 0 NOT NULL,
	`skipped_count` integer DEFAULT 0 NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`errors` text,
	`logs` text,
	FOREIGN KEY (`enrichment_rule_id`) REFERENCES `EnrichmentRules`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "er_status" CHECK("EnrichmentRuns"."status" IN ('running', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `idx_er_rule_id` ON `EnrichmentRuns` (`enrichment_rule_id`);--> statement-breakpoint
CREATE TABLE `EntityMeta` (
	`table_name` text PRIMARY KEY NOT NULL,
	`schema_name` text DEFAULT 'workspace' NOT NULL,
	`display_column` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `EvidenceCatalog` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`url` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`source` text DEFAULT 'web' NOT NULL,
	`source_metadata` text,
	`pdf_storage_path` text,
	`pdf_status` text DEFAULT 'none' NOT NULL,
	`pdf_error` text,
	`content_hash` text,
	`embedding_status` text DEFAULT 'none' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `EvidenceChunks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`evidence_id` integer NOT NULL,
	`chunk_index` integer NOT NULL,
	`content` text NOT NULL,
	`embedding` blob NOT NULL,
	`token_count` integer NOT NULL,
	`page_numbers` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`evidence_id`) REFERENCES `EvidenceCatalog`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_evidence_chunks_evidence_id` ON `EvidenceChunks` (`evidence_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `EvidenceChunks_evidence_id_chunk_index_unique` ON `EvidenceChunks` (`evidence_id`,`chunk_index`);--> statement-breakpoint
CREATE TABLE `GateRuns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`change_request_id` integer NOT NULL,
	`gate_id` integer,
	`model` text NOT NULL,
	`messages` text NOT NULL,
	`response` text,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`total_tokens` integer,
	`duration_ms` integer,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`change_request_id`) REFERENCES `ChangeRequests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`gate_id`) REFERENCES `Gates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_gate_runs_cr_id` ON `GateRuns` (`change_request_id`);--> statement-breakpoint
CREATE TABLE `Gates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`description` text NOT NULL,
	`tables` text
);
--> statement-breakpoint
CREATE TABLE `McpTokens` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_used_at` text,
	`revoked` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_tokens_hash` ON `McpTokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tokens_user_id` ON `McpTokens` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `McpTokens_token_hash_unique` ON `McpTokens` (`token_hash`);--> statement-breakpoint
CREATE TABLE `OAuthAuthCodes` (
	`code` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`mcp_token` text NOT NULL,
	`code_challenge` text NOT NULL,
	`code_challenge_method` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `OAuthClients`(`client_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_oauth_codes_expires` ON `OAuthAuthCodes` (`expires_at`);--> statement-breakpoint
CREATE TABLE `OAuthClients` (
	`client_id` text PRIMARY KEY NOT NULL,
	`client_secret` text,
	`redirect_uris` text NOT NULL,
	`client_name` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `Profile` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`user_id` text,
	`name` text,
	`role` text DEFAULT 'collaborator' NOT NULL,
	CONSTRAINT "Profile_role_check" CHECK("Profile"."role" IN ('admin', 'collaborator'))
);
--> statement-breakpoint
CREATE INDEX `idx_profile_user_id` ON `Profile` (`user_id`);--> statement-breakpoint
CREATE TABLE `QualityAssessmentMessages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quality_assessment_id` integer NOT NULL,
	`role` text NOT NULL,
	`content` text,
	`tool_calls` text,
	`tool_call_id` text,
	`name` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`quality_assessment_id`) REFERENCES `QualityAssessments`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "qam_role" CHECK("QualityAssessmentMessages"."role" IN ('system', 'user', 'assistant', 'tool'))
);
--> statement-breakpoint
CREATE INDEX `idx_qam_assessment_id` ON `QualityAssessmentMessages` (`quality_assessment_id`);--> statement-breakpoint
CREATE TABLE `QualityAssessments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`table_name` text NOT NULL,
	`row_id` integer NOT NULL,
	`status` text NOT NULL,
	`summary` text,
	`details` text,
	`messages` text,
	`response` text,
	`model` text NOT NULL,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`total_tokens` integer,
	`duration_ms` integer,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "qa_status" CHECK("QualityAssessments"."status" IN ('running', 'passed', 'issues_found', 'error'))
);
--> statement-breakpoint
CREATE INDEX `idx_qa_entity` ON `QualityAssessments` (`table_name`,`row_id`);--> statement-breakpoint
CREATE TABLE `RuleViolations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quality_assessment_id` integer NOT NULL,
	`coding_rule_id` integer NOT NULL,
	`table_name` text NOT NULL,
	`row_id` integer NOT NULL,
	`field` text NOT NULL,
	`severity` text NOT NULL,
	`message` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`quality_assessment_id`) REFERENCES `QualityAssessments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`coding_rule_id`) REFERENCES `CodingRules`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "rv_severity" CHECK("RuleViolations"."severity" IN ('error', 'warning', 'info'))
);
--> statement-breakpoint
CREATE INDEX `idx_rv_coding_rule_id` ON `RuleViolations` (`coding_rule_id`);--> statement-breakpoint
CREATE INDEX `idx_rv_assessment_id` ON `RuleViolations` (`quality_assessment_id`);--> statement-breakpoint
CREATE INDEX `idx_rv_entity` ON `RuleViolations` (`table_name`,`row_id`);--> statement-breakpoint
CREATE TABLE `UserPreferences` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`preference_key` text NOT NULL,
	`preference_value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `UserPreferences_user_id_preference_key_unique` ON `UserPreferences` (`user_id`,`preference_key`);--> statement-breakpoint
CREATE TABLE `WorkspaceSettings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);

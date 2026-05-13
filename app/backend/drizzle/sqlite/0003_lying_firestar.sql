CREATE TABLE `ChatMessages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chat_session_id` integer NOT NULL,
	`role` text NOT NULL,
	`content` text,
	`tool_calls` text,
	`tool_call_id` text,
	`name` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`chat_session_id`) REFERENCES `ChatSessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chat_message_role" CHECK("ChatMessages"."role" IN ('system', 'user', 'assistant', 'tool'))
);
--> statement-breakpoint
CREATE INDEX `idx_chat_messages_session_id` ON `ChatMessages` (`chat_session_id`);--> statement-breakpoint
CREATE TABLE `ChatSessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`model` text NOT NULL,
	`token_provider_id` integer,
	`initiated_by_user_id` text,
	`initiated_by_email` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_message_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`token_provider_id`) REFERENCES `TokenProviders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_chat_sessions_last_message` ON `ChatSessions` (`last_message_at`);
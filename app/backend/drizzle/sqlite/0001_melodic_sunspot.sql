CREATE TABLE `TokenProviders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`config` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `token_providers_name_unique` ON `TokenProviders` (`name`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_AgenticLoops` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`system_message` text NOT NULL,
	`user_message` text NOT NULL,
	`model` text NOT NULL,
	`token_provider_id` integer,
	`allowed_tools` text NOT NULL,
	`max_iterations` integer DEFAULT 100 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`token_provider_id`) REFERENCES `TokenProviders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_AgenticLoops`("id", "name", "description", "system_message", "user_message", "model", "token_provider_id", "allowed_tools", "max_iterations", "created_at", "updated_at") SELECT "id", "name", "description", "system_message", "user_message", "model", NULL, "allowed_tools", "max_iterations", "created_at", "updated_at" FROM `AgenticLoops`;--> statement-breakpoint
DROP TABLE `AgenticLoops`;--> statement-breakpoint
ALTER TABLE `__new_AgenticLoops` RENAME TO `AgenticLoops`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
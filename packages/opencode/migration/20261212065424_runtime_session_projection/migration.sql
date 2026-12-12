CREATE TABLE `runtime_session_projection` (
	`dsh_session_id` text PRIMARY KEY,
	`octo_session_id` text NOT NULL,
	`directory` text NOT NULL,
	`title` text,
	`agent` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_seq` integer DEFAULT 0 NOT NULL,
	`message_count` integer DEFAULT 0 NOT NULL,
	`tool_call_count` integer DEFAULT 0 NOT NULL,
	`running` integer DEFAULT false NOT NULL,
	`migrated` integer DEFAULT false NOT NULL,
	`refreshed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `runtime_session_projection_updated_idx` ON `runtime_session_projection` (`updated_at`);--> statement-breakpoint
CREATE INDEX `runtime_session_projection_octo_idx` ON `runtime_session_projection` (`octo_session_id`);
CREATE TABLE `runtime_session_map` (
	`dsh_session_id` text PRIMARY KEY,
	`octo_session_id` text NOT NULL,
	`directory` text NOT NULL,
	`agent` text,
	`title` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`migrated` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `runtime_session_map_octo_idx` ON `runtime_session_map` (`octo_session_id`);
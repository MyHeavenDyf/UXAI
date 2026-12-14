CREATE TABLE `runtime_message_overlay` (
	`session_id` text NOT NULL,
	`message_id` text NOT NULL,
	`part_id` text DEFAULT '' NOT NULL,
	`hidden` integer DEFAULT 0 NOT NULL,
	`text` text,
	`reason` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `runtime_message_overlay_pk` PRIMARY KEY(`session_id`, `message_id`, `part_id`)
);
--> statement-breakpoint
CREATE INDEX `runtime_message_overlay_session_idx` ON `runtime_message_overlay` (`session_id`);

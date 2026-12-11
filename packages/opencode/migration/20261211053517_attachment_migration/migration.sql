CREATE TABLE `attachment_migration_state` (
	`id` text PRIMARY KEY,
	`cursor` text DEFAULT '' NOT NULL,
	`paused` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `attachment_migration` (
	`part_id` text PRIMARY KEY,
	`original` text NOT NULL,
	`migrated` text,
	`status` text NOT NULL,
	`error` text,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `attachment_migration_status_idx` ON `attachment_migration` (`status`);
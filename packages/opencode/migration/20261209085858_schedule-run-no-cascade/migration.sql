CREATE TABLE IF NOT EXISTS `schedule_task` (
	`id` text PRIMARY KEY,
	`directory` text NOT NULL,
	`name` text,
	`prompt` text NOT NULL,
	`schedule_kind` text NOT NULL,
	`schedule` text NOT NULL,
	`timezone` text,
	`session_target` text DEFAULT 'isolated' NOT NULL,
	`source` text NOT NULL,
	`source_session_id` text,
	`permission` text,
	`agent` text,
	`model` text,
	`status` text DEFAULT 'enabled' NOT NULL,
	`next_run_at` integer NOT NULL,
	`last_run_at` integer,
	`expires_at` integer,
	`timeout_ms` integer DEFAULT 900000 NOT NULL,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `schedule_task_directory_status_next_idx` ON `schedule_task` (`directory`,`status`,`next_run_at`);
--> statement-breakpoint
-- Rebuild schedule_run without the task_id foreign key: run rows (and the
-- sessions they reference) survive task deletion as the audit trail. The
-- table is empty-or-absent at this point in every database.
DROP TABLE IF EXISTS `schedule_run`;
--> statement-breakpoint
CREATE TABLE `schedule_run` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`session_id` text,
	`status` text NOT NULL,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `schedule_run_task_id_idx` ON `schedule_run` (`task_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `schedule_run_task_status_idx` ON `schedule_run` (`task_id`,`status`);

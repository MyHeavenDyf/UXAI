CREATE TABLE `runtime_task` (
	`id` text PRIMARY KEY,
	`session_id` text,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`title` text,
	`payload` text,
	`result` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `runtime_task_status_idx` ON `runtime_task` (`status`);--> statement-breakpoint
CREATE INDEX `runtime_task_session_idx` ON `runtime_task` (`session_id`);
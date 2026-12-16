CREATE TABLE `runtime_dispatch` (
	`action_id` text PRIMARY KEY,
	`plan_id` text NOT NULL,
	`kind` text NOT NULL,
	`recovery_epoch` integer NOT NULL,
	`idempotency_key` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`receipt` text,
	`error` text,
	`retry_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `runtime_dispatch_plan_idx` ON `runtime_dispatch` (`plan_id`);--> statement-breakpoint
CREATE INDEX `runtime_dispatch_status_idx` ON `runtime_dispatch` (`status`);
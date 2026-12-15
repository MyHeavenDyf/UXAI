CREATE TABLE `runtime_evidence` (
	`evidence_id` text PRIMARY KEY,
	`plan_id` text NOT NULL,
	`step_id` text NOT NULL,
	`session_id` text,
	`fence` integer NOT NULL,
	`tool` text NOT NULL,
	`command` text,
	`exit_code` integer,
	`output_hash` text,
	`output_summary` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `runtime_evidence_step_idx` ON `runtime_evidence` (`plan_id`,`step_id`);--> statement-breakpoint
CREATE INDEX `runtime_evidence_session_idx` ON `runtime_evidence` (`session_id`);
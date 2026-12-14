CREATE TABLE `runtime_session_meta` (
	`dsh_session_id` text PRIMARY KEY,
	`pinned` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);

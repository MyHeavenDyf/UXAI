CREATE TABLE `sidebar_draft_attachment` (
	`id` text PRIMARY KEY,
	`draft_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`filename` text NOT NULL,
	`mime` text,
	`size` integer NOT NULL,
	`kind` text,
	`source` text NOT NULL,
	`storage_key` text NOT NULL,
	`original_path` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_sidebar_draft_attachment_draft_id_sidebar_draft_id_fk` FOREIGN KEY (`draft_id`) REFERENCES `sidebar_draft`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sidebar_draft` (
	`id` text PRIMARY KEY,
	`scope` text NOT NULL,
	`sidebar_project_id` text,
	`group_id` text,
	`session_id` text,
	`content_json` text NOT NULL,
	`preview_text` text NOT NULL,
	`content_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`non_empty` integer DEFAULT 1 NOT NULL,
	`legacy_key` text,
	`pending_submission_id` text,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL,
	CONSTRAINT `fk_sidebar_draft_sidebar_project_id_sidebar_project_id_fk` FOREIGN KEY (`sidebar_project_id`) REFERENCES `sidebar_project`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_sidebar_draft_group_id_session_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `session_group`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_sidebar_draft_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sidebar_project_path` (
	`sidebar_project_id` text NOT NULL,
	`path` text NOT NULL,
	`path_key` text NOT NULL,
	`is_primary` integer DEFAULT 0 NOT NULL,
	`time_created` integer NOT NULL,
	CONSTRAINT `sidebar_project_path_pk` PRIMARY KEY(`sidebar_project_id`, `path_key`),
	CONSTRAINT `fk_sidebar_project_path_sidebar_project_id_sidebar_project_id_fk` FOREIGN KEY (`sidebar_project_id`) REFERENCES `sidebar_project`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sidebar_project` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`base_project_id` text NOT NULL,
	`display_name` text,
	`pinned` integer DEFAULT 0 NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`hidden_at` integer,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sidebar_migration` (
	`name` text PRIMARY KEY,
	`state` text NOT NULL,
	`cursor` text,
	`stats_json` text,
	`last_error` text,
	`started_at` integer,
	`completed_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sidebar_submission` (
	`id` text PRIMARY KEY,
	`draft_id` text,
	`draft_revision` integer,
	`scope` text NOT NULL,
	`sidebar_project_id` text NOT NULL,
	`target_group_id` text,
	`directory` text NOT NULL,
	`first_message_id` text,
	`session_id` text,
	`message_id` text,
	`state` text NOT NULL,
	`request_hash` text NOT NULL,
	`error_code` text,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `session_group` ADD `sidebar_project_id` text REFERENCES sidebar_project(id);--> statement-breakpoint
ALTER TABLE `session` ADD `scope` text DEFAULT 'general' NOT NULL;--> statement-breakpoint
ALTER TABLE `session` ADD `sidebar_project_id` text REFERENCES sidebar_project(id);--> statement-breakpoint
CREATE INDEX `session_group_project_namespace_position_idx` ON `session_group` (`sidebar_project_id`,`namespace`,`position`);--> statement-breakpoint
CREATE INDEX `session_scope_sidebar_project_parent_archived_updated_idx` ON `session` (`scope`,`sidebar_project_id`,`parent_id`,`time_archived`,`time_updated`);--> statement-breakpoint
CREATE INDEX `session_scope_updated_idx` ON `session` (`scope`,`time_updated`);--> statement-breakpoint
CREATE INDEX `sidebar_draft_attachment_draft_position_idx` ON `sidebar_draft_attachment` (`draft_id`,`position`);--> statement-breakpoint
CREATE INDEX `sidebar_draft_scope_project_group_non_empty_idx` ON `sidebar_draft` (`scope`,`sidebar_project_id`,`group_id`,`non_empty`);--> statement-breakpoint
CREATE UNIQUE INDEX `sidebar_draft_session_idx` ON `sidebar_draft` (`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sidebar_draft_legacy_key_idx` ON `sidebar_draft` (`legacy_key`);--> statement-breakpoint
CREATE INDEX `sidebar_draft_pending_submission_idx` ON `sidebar_draft` (`pending_submission_id`);--> statement-breakpoint
CREATE INDEX `sidebar_project_path_path_key_idx` ON `sidebar_project_path` (`path_key`);--> statement-breakpoint
CREATE INDEX `sidebar_project_path_project_primary_idx` ON `sidebar_project_path` (`sidebar_project_id`,`is_primary`);--> statement-breakpoint
CREATE UNIQUE INDEX `sidebar_project_path_primary_idx` ON `sidebar_project_path` (`sidebar_project_id`) WHERE "sidebar_project_path"."is_primary" = 1;--> statement-breakpoint
CREATE INDEX `sidebar_project_kind_hidden_pinned_position_idx` ON `sidebar_project` (`kind`,`hidden_at`,`pinned`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `sidebar_project_default_idx` ON `sidebar_project` (`kind`) WHERE "sidebar_project"."kind" = 'default';--> statement-breakpoint
CREATE UNIQUE INDEX `sidebar_submission_draft_revision_idx` ON `sidebar_submission` (`draft_id`,`draft_revision`);--> statement-breakpoint
CREATE INDEX `sidebar_submission_session_idx` ON `sidebar_submission` (`session_id`);--> statement-breakpoint
CREATE INDEX `sidebar_submission_time_created_idx` ON `sidebar_submission` (`time_created`);
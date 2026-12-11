CREATE TABLE `attachment_asset` (
	`id` text PRIMARY KEY,
	`sha256` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`storage_key` text NOT NULL,
	`extension` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `attachment_reference` (
	`id` text PRIMARY KEY,
	`asset_id` text NOT NULL,
	`session_id` text NOT NULL,
	`message_id` text NOT NULL,
	`part_id` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_attachment_reference_asset_id_attachment_asset_id_fk` FOREIGN KEY (`asset_id`) REFERENCES `attachment_asset`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `fk_attachment_reference_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_attachment_reference_message_id_message_id_fk` FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_attachment_reference_part_id_part_id_fk` FOREIGN KEY (`part_id`) REFERENCES `part`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_asset_sha256_idx` ON `attachment_asset` (`sha256`);--> statement-breakpoint
CREATE INDEX `attachment_reference_asset_idx` ON `attachment_reference` (`asset_id`);--> statement-breakpoint
CREATE INDEX `attachment_reference_session_idx` ON `attachment_reference` (`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_reference_part_asset_idx` ON `attachment_reference` (`part_id`,`asset_id`);
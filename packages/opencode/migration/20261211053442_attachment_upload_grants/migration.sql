CREATE TABLE `attachment_upload` (
	`id` text PRIMARY KEY,
	`asset_id` text NOT NULL,
	`session_id` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_attachment_upload_asset_id_attachment_asset_id_fk` FOREIGN KEY (`asset_id`) REFERENCES `attachment_asset`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_attachment_upload_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_upload_asset_session_idx` ON `attachment_upload` (`asset_id`,`session_id`);
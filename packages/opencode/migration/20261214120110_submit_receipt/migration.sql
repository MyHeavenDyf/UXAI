CREATE TABLE `submit_receipt` (
	`session_id` text NOT NULL,
	`key` text NOT NULL,
	`payload_hash` text NOT NULL,
	`receipt` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `submit_receipt_pk` PRIMARY KEY(`session_id`, `key`)
);

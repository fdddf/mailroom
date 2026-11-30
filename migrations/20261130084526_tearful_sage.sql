CREATE TABLE `draft` (
	`id` text PRIMARY KEY NOT NULL,
	`domain_id` integer,
	`from_addr` text DEFAULT '' NOT NULL,
	`to_text` text DEFAULT '' NOT NULL,
	`cc_text` text DEFAULT '' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`message` text DEFAULT '' NOT NULL,
	`format` text DEFAULT 'text' NOT NULL,
	`signature_id` integer,
	`files` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`domain_id`) REFERENCES `domain`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `draft_domain` ON `draft` (`domain_id`,`updated_at`);
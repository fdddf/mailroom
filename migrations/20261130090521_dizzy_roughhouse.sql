ALTER TABLE `draft` ADD `version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `draft` ADD `editor` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `draft` ADD `sending_at` text;
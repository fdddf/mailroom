ALTER TABLE `draft` ADD `reply_to_id` integer;--> statement-breakpoint
CREATE INDEX `draft_reply` ON `draft` (`reply_to_id`);
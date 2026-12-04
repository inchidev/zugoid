-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- New: browser_bookmarks
CREATE TABLE `browser_bookmarks` ( `id` text PRIMARY KEY NOT NULL, `space_id` text NOT NULL, `name` text NOT NULL, `url` text NOT NULL, `created_by` text, `created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL, `updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL, FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade, FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null );
--> statement-breakpoint
CREATE UNIQUE INDEX `browser_bookmarks_space_url` ON `browser_bookmarks` (`space_id`,`url`);
--> statement-breakpoint
CREATE INDEX `browser_bookmarks_space_position` ON `browser_bookmarks` (`space_id`,`created_at`,`id`);

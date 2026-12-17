-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- New: data_restore_pages, data_stores
CREATE TABLE `data_stores` ( `id` text PRIMARY KEY NOT NULL, `space_id` text NOT NULL, `name` text NOT NULL, `storage_key` text NOT NULL, `deleted_at` text, `created_by` text NOT NULL, `created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL, `updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL, FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE no action, FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action );
--> statement-breakpoint
CREATE TABLE `data_restore_pages` ( `store_id` text NOT NULL, `part` integer NOT NULL, `payload` text NOT NULL, PRIMARY KEY(`store_id`, `part`), FOREIGN KEY (`store_id`) REFERENCES `data_stores`(`id`) ON UPDATE no action ON DELETE cascade );
--> statement-breakpoint
CREATE UNIQUE INDEX `data_stores_name_unique` ON `data_stores` (`space_id`,lower("name"));

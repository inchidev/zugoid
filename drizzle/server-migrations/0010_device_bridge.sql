-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- New: device_commands, device_pairings, devices
CREATE TABLE `devices` ( `id` text PRIMARY KEY NOT NULL, `name` text NOT NULL, `platform` text DEFAULT 'macos' NOT NULL, `token_hash` text NOT NULL, `owner_user_id` text NOT NULL, `enabled` integer DEFAULT true NOT NULL, `last_seen` text, `created_at` text NOT NULL, FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action );
--> statement-breakpoint
CREATE TABLE `device_commands` ( `id` text PRIMARY KEY NOT NULL, `device_id` text NOT NULL, `tool` text NOT NULL, `args_json` text DEFAULT '{}' NOT NULL, `status` text DEFAULT 'queued' NOT NULL, `result_json` text, `error` text, `created_by` text NOT NULL, `created_at` text NOT NULL, `expires_at` text NOT NULL, `claimed_at` text, `completed_at` text, FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action, FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action );
--> statement-breakpoint
CREATE TABLE `device_pairings` ( `token_hash` text PRIMARY KEY NOT NULL, `name` text NOT NULL, `created_by` text NOT NULL, `expires_at` text NOT NULL, FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action );
--> statement-breakpoint
CREATE INDEX `device_commands_device` ON `device_commands` (`device_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `devices_owner` ON `devices` (`owner_user_id`);

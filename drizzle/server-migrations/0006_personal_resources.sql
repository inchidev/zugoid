-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- New: personal_agents
CREATE TABLE `personal_agents` ( `member_id` text PRIMARY KEY NOT NULL, `agent_id` text NOT NULL, FOREIGN KEY (`member_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action, FOREIGN KEY (`agent_id`) REFERENCES `agents`(`user_id`) ON UPDATE no action ON DELETE cascade );
--> statement-breakpoint
CREATE UNIQUE INDEX `personal_agents_agent_id_unique` ON `personal_agents` (`agent_id`);

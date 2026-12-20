-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- New: kit_revisions
CREATE TABLE `kit_revisions` ( `space_id` text NOT NULL, `publisher` text NOT NULL, `kit_id` text NOT NULL, `revision` integer NOT NULL, `version` text NOT NULL, `digest` text NOT NULL, `manifest` text NOT NULL, `bindings` text NOT NULL, `actor_id` text NOT NULL, `request_id` text NOT NULL, `request_hash` text NOT NULL, `created_at` text NOT NULL, PRIMARY KEY(`space_id`, `publisher`, `kit_id`, `revision`), FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade );
--> statement-breakpoint
CREATE UNIQUE INDEX `kit_revisions_request_id_unique` ON `kit_revisions` (`request_id`);
--> statement-breakpoint
CREATE INDEX `kit_release_idx` ON `kit_revisions` (`publisher`,`kit_id`,`version`);

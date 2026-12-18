-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- Changed: attachments
PRAGMA defer_foreign_keys = on;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `message_search_after_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `message_search_after_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `message_search_after_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `agents_pi_only_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `channel_member_read_baseline`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `member_read_baseline_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `member_read_baseline_activate`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `role_policy_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `role_policy_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `role_policy_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `role_default_policy`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `database_default_view_after_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `users_join_default_space_on_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `users_join_default_space_on_activate`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `users_leave_spaces_on_removal`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `channels_thread_inherits_space`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `channels_conversation_parent`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `tasks_assign_number_after_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `tasks_hierarchy_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `tasks_hierarchy_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `email_mailboxes_are_sources`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `customer_widgets_are_sources`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `customer_telegram_bots_are_sources`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `audit_log_finds_space`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `document_revision_before_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_item_cleanup`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_item_insert_scope`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_item_move_scope`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_item_identity`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `canvas_nodes_item_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `canvas_edges_item_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `canvas_nodes_item_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `canvas_edges_item_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_references_database_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_references_task_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `database_view_bookmarks_after_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `item_attachments_cleanup_after_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_move`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_links_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_links_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_store_count`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_page_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_page_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_field_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_field_update`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_field_delete`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_table_insert`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `data_catalog_table_delete`;
--> statement-breakpoint
CREATE TABLE `zugoid_keep_attachments` AS SELECT rowid AS `zugoid_keep_rowid`, * FROM `attachments`;
--> statement-breakpoint
DELETE FROM `attachments`;
--> statement-breakpoint
DROP TABLE `attachments`;
--> statement-breakpoint
CREATE TABLE `attachments` ( `id` text PRIMARY KEY NOT NULL, `message_id` text, `channel_id` text NOT NULL, `uploader_id` text NOT NULL, `r2_key` text NOT NULL, `filename` text NOT NULL, `content_type` text NOT NULL, `size_bytes` integer NOT NULL, `width` integer, `height` integer, `created_at` text NOT NULL, `position` integer DEFAULT 0 NOT NULL, FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade, FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade, FOREIGN KEY (`uploader_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action, CONSTRAINT "attachments_size_check" CHECK("attachments"."size_bytes" > 0) );
--> statement-breakpoint
INSERT INTO `attachments` (rowid, `id`, `message_id`, `channel_id`, `uploader_id`, `r2_key`, `filename`, `content_type`, `size_bytes`, `width`, `height`, `created_at`) SELECT `zugoid_keep_rowid`, `id`, `message_id`, `channel_id`, `uploader_id`, `r2_key`, `filename`, `content_type`, `size_bytes`, `width`, `height`, `created_at` FROM `zugoid_keep_attachments` ORDER BY `zugoid_keep_rowid`;
--> statement-breakpoint
DROP TABLE `zugoid_keep_attachments`;
--> statement-breakpoint
CREATE UNIQUE INDEX `attachments_r2_key_unique` ON `attachments` (`r2_key`);
--> statement-breakpoint
CREATE INDEX `attachments_message_id_idx` ON `attachments` (`message_id`,`position`,`created_at`,`id`);
--> statement-breakpoint
CREATE INDEX `attachments_channel_id_idx` ON `attachments` (`channel_id`);
--> statement-breakpoint
CREATE INDEX `attachments_uploader_id_idx` ON `attachments` (`uploader_id`);
--> statement-breakpoint
CREATE TRIGGER `message_search_after_delete` AFTER DELETE ON `messages` BEGIN DELETE FROM `message_search` WHERE `message_id` = OLD.`id`; END;
--> statement-breakpoint
CREATE TRIGGER `message_search_after_insert` AFTER INSERT ON `messages` WHEN NEW.`deleted_at` IS NULL AND length(trim(NEW.`content`)) > 0 BEGIN INSERT INTO `message_search` (`message_id`, `content`) VALUES (NEW.`id`, NEW.`content`); END;
--> statement-breakpoint
CREATE TRIGGER `message_search_after_update` AFTER UPDATE OF `content`, `deleted_at` ON `messages` BEGIN DELETE FROM `message_search` WHERE `message_id` = OLD.`id`; INSERT INTO `message_search` (`message_id`, `content`) SELECT NEW.`id`, NEW.`content` WHERE NEW.`deleted_at` IS NULL AND length(trim(NEW.`content`)) > 0; END;
--> statement-breakpoint
CREATE TRIGGER agents_pi_only_insert AFTER INSERT ON agents WHEN NEW.harness <> 'pi' BEGIN UPDATE agents SET harness='pi' WHERE user_id=NEW.user_id; END;
--> statement-breakpoint
CREATE TRIGGER channel_member_read_baseline AFTER INSERT ON channel_members BEGIN INSERT INTO channel_reads(channel_id,user_id,last_read_message_id,updated_at) SELECT c.id,NEW.user_id,MAX(m.id),NEW.joined_at FROM channels c JOIN messages m ON m.channel_id=c.id WHERE c.id=NEW.channel_id OR c.parent_id=NEW.channel_id GROUP BY c.id ON CONFLICT(channel_id,user_id) DO UPDATE SET last_read_message_id=excluded.last_read_message_id; END;
--> statement-breakpoint
CREATE TRIGGER member_read_baseline_insert AFTER INSERT ON users WHEN NEW.status='active' BEGIN INSERT OR IGNORE INTO channel_reads(channel_id,user_id,last_read_message_id,updated_at) SELECT c.id,NEW.id,MAX(m.id),NEW.updated_at FROM channels c JOIN messages m ON m.channel_id=c.id LEFT JOIN channels parent ON parent.id=c.parent_id WHERE COALESCE(parent.visibility,c.visibility)='server' AND m.created_at<=COALESCE(NEW.joined_at,NEW.created_at) GROUP BY c.id; END;
--> statement-breakpoint
CREATE TRIGGER member_read_baseline_activate AFTER UPDATE OF status ON users WHEN NEW.status='active' AND OLD.status<>'active' BEGIN INSERT INTO channel_reads(channel_id,user_id,last_read_message_id,updated_at) SELECT c.id,NEW.id,MAX(m.id),NEW.updated_at FROM channels c JOIN messages m ON m.channel_id=c.id LEFT JOIN channels parent ON parent.id=c.parent_id WHERE COALESCE(parent.visibility,c.visibility)='server' AND m.created_at<=COALESCE(NEW.joined_at,NEW.created_at) GROUP BY c.id ON CONFLICT(channel_id,user_id) DO UPDATE SET last_read_message_id=excluded.last_read_message_id; END;
--> statement-breakpoint
CREATE TRIGGER role_policy_insert AFTER INSERT ON role_policies BEGIN UPDATE roles SET permissions_bitmask = (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1) <> 0) THEN 1 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2) <> 0) THEN 2 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4) <> 0) THEN 4 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8) <> 0) THEN 8 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16) <> 0) THEN 16 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 32) <> 0) THEN 32 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 64) <> 0) THEN 64 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 128) <> 0) THEN 128 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 256) <> 0) THEN 256 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 512) <> 0) THEN 512 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1024) <> 0) THEN 1024 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2048) <> 0) THEN 2048 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4096) <> 0) THEN 4096 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8192) <> 0) THEN 8192 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16384) <> 0) THEN 16384 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 32768) <> 0) THEN 32768 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 65536) <> 0) THEN 65536 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 131072) <> 0) THEN 131072 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 262144) <> 0) THEN 262144 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 524288) <> 0) THEN 524288 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1048576) <> 0) THEN 1048576 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2097152) <> 0) THEN 2097152 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4194304) <> 0) THEN 4194304 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8388608) <> 0) THEN 8388608 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16777216) <> 0) THEN 16777216 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 33554432) <> 0) THEN 33554432 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 67108864) <> 0) THEN 67108864 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 134217728) <> 0) THEN 134217728 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 268435456) <> 0) THEN 268435456 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 536870912) <> 0) THEN 536870912 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1073741824) <> 0) THEN 1073741824 ELSE 0 END) WHERE id=NEW.role_id; END;
--> statement-breakpoint
CREATE TRIGGER role_policy_delete AFTER DELETE ON role_policies BEGIN UPDATE roles SET permissions_bitmask = (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1) <> 0) THEN 1 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2) <> 0) THEN 2 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4) <> 0) THEN 4 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8) <> 0) THEN 8 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16) <> 0) THEN 16 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 32) <> 0) THEN 32 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 64) <> 0) THEN 64 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 128) <> 0) THEN 128 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 256) <> 0) THEN 256 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 512) <> 0) THEN 512 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1024) <> 0) THEN 1024 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2048) <> 0) THEN 2048 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4096) <> 0) THEN 4096 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8192) <> 0) THEN 8192 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16384) <> 0) THEN 16384 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 32768) <> 0) THEN 32768 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 65536) <> 0) THEN 65536 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 131072) <> 0) THEN 131072 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 262144) <> 0) THEN 262144 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 524288) <> 0) THEN 524288 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1048576) <> 0) THEN 1048576 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2097152) <> 0) THEN 2097152 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4194304) <> 0) THEN 4194304 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8388608) <> 0) THEN 8388608 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16777216) <> 0) THEN 16777216 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 33554432) <> 0) THEN 33554432 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 67108864) <> 0) THEN 67108864 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 134217728) <> 0) THEN 134217728 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 268435456) <> 0) THEN 268435456 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 536870912) <> 0) THEN 536870912 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1073741824) <> 0) THEN 1073741824 ELSE 0 END) WHERE id=OLD.role_id; END;
--> statement-breakpoint
CREATE TRIGGER role_policy_update AFTER UPDATE OF permissions_bitmask ON project_policies BEGIN UPDATE roles SET permissions_bitmask = (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1) <> 0) THEN 1 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2) <> 0) THEN 2 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4) <> 0) THEN 4 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8) <> 0) THEN 8 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16) <> 0) THEN 16 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 32) <> 0) THEN 32 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 64) <> 0) THEN 64 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 128) <> 0) THEN 128 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 256) <> 0) THEN 256 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 512) <> 0) THEN 512 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1024) <> 0) THEN 1024 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2048) <> 0) THEN 2048 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4096) <> 0) THEN 4096 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8192) <> 0) THEN 8192 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16384) <> 0) THEN 16384 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 32768) <> 0) THEN 32768 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 65536) <> 0) THEN 65536 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 131072) <> 0) THEN 131072 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 262144) <> 0) THEN 262144 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 524288) <> 0) THEN 524288 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1048576) <> 0) THEN 1048576 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 2097152) <> 0) THEN 2097152 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 4194304) <> 0) THEN 4194304 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 8388608) <> 0) THEN 8388608 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 16777216) <> 0) THEN 16777216 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 33554432) <> 0) THEN 33554432 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 67108864) <> 0) THEN 67108864 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 134217728) <> 0) THEN 134217728 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 268435456) <> 0) THEN 268435456 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 536870912) <> 0) THEN 536870912 ELSE 0 END) + (CASE WHEN EXISTS (SELECT 1 FROM role_policies rp JOIN project_policies p ON p.id=rp.policy_id WHERE rp.role_id=roles.id AND (p.permissions_bitmask & 1073741824) <> 0) THEN 1073741824 ELSE 0 END) WHERE id IN (SELECT role_id FROM role_policies WHERE policy_id=NEW.id); END;
--> statement-breakpoint
CREATE TRIGGER role_default_policy AFTER INSERT ON roles WHEN NEW.key IN ('owner','admin','member') BEGIN INSERT INTO role_policies(role_id,policy_id) VALUES (NEW.id, CASE NEW.key WHEN 'owner' THEN 'server-policy-owner' WHEN 'admin' THEN 'server-policy-admin' ELSE 'server-policy-member' END); END;
--> statement-breakpoint
CREATE TRIGGER `database_default_view_after_insert` AFTER INSERT ON `database_definitions` BEGIN INSERT INTO `database_views` (`id`, `database_id`, `name`, `layout`, `position`, `created_by`, `created_at`, `updated_at`) VALUES ('default:' || NEW.`id`, NEW.`id`, 'All records', 'table', 1024, NEW.`created_by`, NEW.`created_at`, NEW.`updated_at`); END;
--> statement-breakpoint
CREATE TRIGGER users_join_default_space_on_insert AFTER INSERT ON users WHEN NEW.status = 'active' BEGIN INSERT OR IGNORE INTO space_members(space_id, user_id) VALUES ('00000000-0000-4000-8000-00000000000d', NEW.id); END;
--> statement-breakpoint
CREATE TRIGGER users_join_default_space_on_activate AFTER UPDATE OF status ON users WHEN NEW.status = 'active' AND OLD.status <> 'active' BEGIN INSERT OR IGNORE INTO space_members(space_id, user_id) VALUES ('00000000-0000-4000-8000-00000000000d', NEW.id); END;
--> statement-breakpoint
CREATE TRIGGER users_leave_spaces_on_removal AFTER UPDATE OF status ON users WHEN NEW.status <> 'active' AND OLD.status = 'active' BEGIN DELETE FROM space_members WHERE user_id = NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER channels_thread_inherits_space AFTER INSERT ON channels WHEN NEW.parent_id IS NOT NULL BEGIN UPDATE channels SET space_id = (SELECT space_id FROM channels WHERE id = NEW.parent_id), section = (SELECT section FROM channels WHERE id = NEW.parent_id) WHERE id = NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER channels_conversation_parent BEFORE INSERT ON channels WHEN NEW.type = 'conversation' AND NOT (NEW.section = 'customers' AND EXISTS (SELECT 1 FROM channels p WHERE p.id = NEW.parent_id AND p.section = 'customers')) AND NOT EXISTS ( SELECT 1 FROM agent_schedules s JOIN channels source ON source.id = s.channel_id WHERE s.id = NEW.id AND s.kind = 'work' AND NEW.parent_id = COALESCE(source.parent_id, source.id) ) BEGIN SELECT RAISE(ABORT, 'channels_conversation_section_check'); END;
--> statement-breakpoint
CREATE TRIGGER `tasks_assign_number_after_insert` AFTER INSERT ON `tasks` WHEN NOT EXISTS (SELECT 1 FROM `task_numbers` WHERE `task_id` = NEW.`id`) BEGIN INSERT INTO `space_task_counters` (`space_id`, `last`) SELECT `space_id`, 1 FROM `task_boards` WHERE `id` = NEW.`board_id` ON CONFLICT (`space_id`) DO UPDATE SET `last` = `last` + 1; INSERT INTO `task_numbers` (`task_id`, `number`, `space_id`) SELECT NEW.`id`, `c`.`last`, `c`.`space_id` FROM `space_task_counters` `c` JOIN `task_boards` `b` ON `b`.`space_id` = `c`.`space_id` WHERE `b`.`id` = NEW.`board_id`; END;
--> statement-breakpoint
CREATE TRIGGER tasks_hierarchy_insert BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'task_hierarchy_boundary') WHERE NEW.parent_task_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM tasks p WHERE p.id=NEW.parent_task_id AND p.board_id=NEW.board_id AND p.project_id IS NEW.project_id ); SELECT RAISE(ABORT, 'task_hierarchy_cycle') WHERE NEW.parent_task_id IS NOT NULL AND EXISTS ( WITH RECURSIVE ancestors(id) AS ( SELECT NEW.parent_task_id UNION SELECT t.parent_task_id FROM tasks t JOIN ancestors a ON t.id=a.id WHERE t.parent_task_id IS NOT NULL ) SELECT 1 FROM ancestors WHERE id=NEW.id ); SELECT RAISE(ABORT, 'task_hierarchy_archived') WHERE EXISTS ( SELECT 1 FROM tasks p WHERE p.id=NEW.parent_task_id AND p.archived_at IS NOT NULL ); END;
--> statement-breakpoint
CREATE TRIGGER tasks_hierarchy_update BEFORE UPDATE OF parent_task_id, board_id, project_id ON tasks BEGIN SELECT RAISE(ABORT, 'task_hierarchy_boundary') WHERE NEW.parent_task_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM tasks p WHERE p.id=NEW.parent_task_id AND p.board_id=NEW.board_id AND p.project_id IS NEW.project_id ); SELECT RAISE(ABORT, 'task_hierarchy_cycle') WHERE NEW.parent_task_id IS NOT NULL AND EXISTS ( WITH RECURSIVE ancestors(id) AS ( SELECT NEW.parent_task_id UNION SELECT t.parent_task_id FROM tasks t JOIN ancestors a ON t.id=a.id WHERE t.parent_task_id IS NOT NULL ) SELECT 1 FROM ancestors WHERE id=NEW.id ); SELECT RAISE(ABORT, 'task_hierarchy_children') WHERE EXISTS ( SELECT 1 FROM tasks c WHERE c.parent_task_id=NEW.id AND (c.board_id<>NEW.board_id OR c.project_id IS NOT NEW.project_id) ); SELECT RAISE(ABORT, 'task_hierarchy_archived') WHERE NEW.parent_task_id IS NOT OLD.parent_task_id AND EXISTS ( SELECT 1 FROM tasks p WHERE p.id=NEW.parent_task_id AND p.archived_at IS NOT NULL ); END;
--> statement-breakpoint
CREATE TRIGGER email_mailboxes_are_sources AFTER INSERT ON email_mailboxes BEGIN UPDATE channels SET section = 'customers' WHERE id = NEW.channel_id; INSERT OR IGNORE INTO customer_sources(channel_id, kind) VALUES (NEW.channel_id, 'mailbox'); END;
--> statement-breakpoint
CREATE TRIGGER customer_widgets_are_sources BEFORE INSERT ON customer_widgets BEGIN UPDATE channels SET section = 'customers' WHERE id = NEW.channel_id; INSERT OR IGNORE INTO customer_sources(channel_id, kind) VALUES (NEW.channel_id, 'widget'); END;
--> statement-breakpoint
CREATE TRIGGER customer_telegram_bots_are_sources BEFORE INSERT ON customer_telegram_bots BEGIN UPDATE channels SET section = 'customers' WHERE id = NEW.channel_id; INSERT OR IGNORE INTO customer_sources(channel_id, kind) VALUES (NEW.channel_id, 'telegram'); END;
--> statement-breakpoint
CREATE TRIGGER audit_log_finds_space AFTER INSERT ON audit_log WHEN NEW.space_id IS NULL AND NEW.target_type NOT IN ('server', 'user', 'role', 'policy', 'ai_function', 'agent_provider', 'onboarding_revision', 'git_connection', 'mcp_connection') BEGIN UPDATE audit_log SET space_id = COALESCE(CASE NEW.target_type WHEN 'space' THEN NEW.target_id WHEN 'channel' THEN (SELECT space_id FROM channels WHERE id = NEW.target_id) WHEN 'mailbox' THEN (SELECT space_id FROM channels WHERE id = NEW.target_id) WHEN 'email_thread' THEN (SELECT space_id FROM channels WHERE id = NEW.target_id) WHEN 'channel_category' THEN (SELECT space_id FROM channel_categories WHERE id = NEW.target_id) WHEN 'message' THEN (SELECT c.space_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = NEW.target_id) WHEN 'project' THEN (SELECT space_id FROM projects WHERE id = NEW.target_id) WHEN 'task_board' THEN (SELECT space_id FROM task_boards WHERE id = NEW.target_id) WHEN 'task' THEN (SELECT b.space_id FROM tasks t JOIN task_boards b ON b.id = t.board_id WHERE t.id = NEW.target_id) WHEN 'task_label' THEN (SELECT b.space_id FROM task_labels l JOIN task_boards b ON b.id = l.board_id WHERE l.id = NEW.target_id) WHEN 'database' THEN (SELECT space_id FROM database_definitions WHERE id = NEW.target_id) WHEN 'database_item' THEN (SELECT d.space_id FROM data_items i JOIN database_definitions d ON d.id = i.database_id WHERE i.id = NEW.target_id) WHEN 'database_field' THEN (SELECT d.space_id FROM database_fields f JOIN database_definitions d ON d.id = f.database_id WHERE f.id = NEW.target_id) WHEN 'database_view' THEN (SELECT d.space_id FROM database_views v JOIN database_definitions d ON d.id = v.database_id WHERE v.id = NEW.target_id) WHEN 'item' THEN (SELECT space_id FROM data_items WHERE id = NEW.target_id) WHEN 'document' THEN (SELECT space_id FROM data_items WHERE id = NEW.target_id) WHEN 'canvas' THEN (SELECT space_id FROM data_items WHERE id = NEW.target_id) WHEN 'canvas_node' THEN (SELECT c.space_id FROM canvas_nodes n JOIN data_items c ON c.id = n.canvas_id WHERE n.id = NEW.target_id) WHEN 'canvas_edge' THEN (SELECT c.space_id FROM canvas_edges e JOIN data_items c ON c.id = e.canvas_id WHERE e.id = NEW.target_id) WHEN 'gadget' THEN (SELECT space_id FROM gadgets WHERE id = NEW.target_id) WHEN 'tool_connection' THEN (SELECT space_id FROM mcp_outbound_connections WHERE id = NEW.target_id) WHEN 'environment' THEN (SELECT space_id FROM agent_environments WHERE id = NEW.target_id) WHEN 'invite' THEN (SELECT space_id FROM invites WHERE code = NEW.target_id) WHEN 'run' THEN (SELECT c.space_id FROM agent_runs r JOIN channels c ON c.id = r.channel_id WHERE r.id = NEW.target_id) WHEN 'agent' THEN (SELECT space_id FROM space_members WHERE user_id = NEW.target_id LIMIT 1) WHEN 'mcp_token' THEN (SELECT m.space_id FROM mcp_access_tokens t JOIN space_members m ON m.user_id = t.subject_id WHERE t.id = NEW.target_id LIMIT 1) WHEN 'customer_contact' THEN (SELECT space_id FROM customer_contacts WHERE id = NEW.target_id) WHEN 'customer_company' THEN (SELECT space_id FROM customer_companies WHERE id = NEW.target_id) WHEN 'customer_conversation' THEN (SELECT space_id FROM channels WHERE id = NEW.target_id) WHEN 'customer_widget' THEN (SELECT space_id FROM channels WHERE id = NEW.target_id) WHEN 'customer_telegram_bot' THEN (SELECT space_id FROM channels WHERE id = NEW.target_id) END, (SELECT MIN(space_id) FROM space_members WHERE user_id = NEW.actor_id HAVING COUNT(*) = 1)) WHERE id = NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER document_revision_before_update BEFORE UPDATE OF title, content ON data_items WHEN OLD.title <> NEW.title OR OLD.content <> NEW.content BEGIN INSERT INTO document_revisions(document_id,version,title,content,saved_at) VALUES(OLD.id,OLD.version,OLD.title,OLD.content,OLD.updated_at); DELETE FROM document_revisions WHERE document_id=OLD.id AND version NOT IN (SELECT version FROM document_revisions WHERE document_id=OLD.id ORDER BY version DESC LIMIT 50); END;
--> statement-breakpoint
CREATE TRIGGER data_item_cleanup AFTER DELETE ON data_items BEGIN DELETE FROM data_bookmarks WHERE target_id=OLD.id AND target_type='item'; DELETE FROM data_references WHERE (source_type IN ('item','record','document','canvas') AND source_id=OLD.id) OR (target_type IN ('item','record','document','canvas') AND target_id=OLD.id); END;
--> statement-breakpoint
CREATE TRIGGER data_item_insert_scope BEFORE INSERT ON data_items BEGIN SELECT CASE WHEN NEW.database_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM database_definitions d WHERE d.id=NEW.database_id AND d.space_id=NEW.space_id AND d.deleted_at IS NULL AND d.archived_at IS NULL) THEN RAISE(ABORT,'item_database_scope') END; SELECT CASE WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM data_items p WHERE p.id=NEW.parent_id AND p.space_id=NEW.space_id AND p.deleted_at IS NULL) THEN RAISE(ABORT,'item_parent_scope') END; SELECT CASE WHEN NEW.parent_id IS NOT NULL AND EXISTS(WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM data_items WHERE id=NEW.parent_id UNION SELECT p.id,p.parent_id FROM data_items p JOIN ancestors a ON p.id=a.parent_id) SELECT 1 FROM ancestors WHERE id=NEW.id) THEN RAISE(ABORT,'item_parent_cycle') END; END;
--> statement-breakpoint
CREATE TRIGGER data_item_move_scope BEFORE UPDATE OF parent_id,database_id,space_id,kind ON data_items BEGIN SELECT CASE WHEN NEW.database_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM database_definitions d WHERE d.id=NEW.database_id AND d.space_id=NEW.space_id AND d.deleted_at IS NULL AND d.archived_at IS NULL) THEN RAISE(ABORT,'item_database_scope') END; SELECT CASE WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM data_items p WHERE p.id=NEW.parent_id AND p.space_id=NEW.space_id AND p.deleted_at IS NULL) THEN RAISE(ABORT,'item_parent_scope') END; SELECT CASE WHEN NEW.parent_id IS NOT NULL AND EXISTS(WITH RECURSIVE ancestors(id,parent_id) AS (SELECT id,parent_id FROM data_items WHERE id=NEW.parent_id UNION SELECT p.id,p.parent_id FROM data_items p JOIN ancestors a ON p.id=a.parent_id) SELECT 1 FROM ancestors WHERE id=NEW.id) THEN RAISE(ABORT,'item_parent_cycle') END; END;
--> statement-breakpoint
CREATE TRIGGER data_item_identity BEFORE UPDATE OF space_id,kind ON data_items WHEN OLD.space_id<>NEW.space_id OR OLD.kind<>NEW.kind BEGIN SELECT RAISE(ABORT,'item_identity_immutable'); END;
--> statement-breakpoint
CREATE TRIGGER canvas_nodes_item_insert BEFORE INSERT ON canvas_nodes WHEN NOT EXISTS(SELECT 1 FROM data_items WHERE id=NEW.canvas_id AND kind='canvas' AND deleted_at IS NULL) BEGIN SELECT RAISE(ABORT,'canvas_item_required'); END;
--> statement-breakpoint
CREATE TRIGGER canvas_edges_item_insert BEFORE INSERT ON canvas_edges WHEN NOT EXISTS(SELECT 1 FROM data_items WHERE id=NEW.canvas_id AND kind='canvas' AND deleted_at IS NULL) BEGIN SELECT RAISE(ABORT,'canvas_item_required'); END;
--> statement-breakpoint
CREATE TRIGGER canvas_nodes_item_update BEFORE UPDATE OF canvas_id ON canvas_nodes WHEN NOT EXISTS(SELECT 1 FROM data_items WHERE id=NEW.canvas_id AND kind='canvas' AND deleted_at IS NULL) BEGIN SELECT RAISE(ABORT,'canvas_item_required'); END;
--> statement-breakpoint
CREATE TRIGGER canvas_edges_item_update BEFORE UPDATE OF canvas_id ON canvas_edges WHEN NOT EXISTS(SELECT 1 FROM data_items WHERE id=NEW.canvas_id AND kind='canvas' AND deleted_at IS NULL) BEGIN SELECT RAISE(ABORT,'canvas_item_required'); END;
--> statement-breakpoint
CREATE TRIGGER data_references_database_delete AFTER DELETE ON database_definitions BEGIN DELETE FROM data_references WHERE (source_type='database' AND source_id=OLD.id) OR (target_type='database' AND target_id=OLD.id); END;
--> statement-breakpoint
CREATE TRIGGER data_references_task_delete AFTER DELETE ON tasks BEGIN DELETE FROM data_references WHERE (source_type='task' AND source_id=OLD.id) OR (target_type='task' AND target_id=OLD.id); END;
--> statement-breakpoint
CREATE TRIGGER database_view_bookmarks_after_delete AFTER DELETE ON database_views BEGIN DELETE FROM data_bookmarks WHERE target_type='database_view' AND target_id=OLD.id; END;
--> statement-breakpoint
CREATE TRIGGER item_attachments_cleanup_after_delete AFTER DELETE ON item_attachments BEGIN INSERT OR IGNORE INTO file_deletions(key, scope_id, created_at) VALUES (OLD.r2_key, OLD.space_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); INSERT OR IGNORE INTO file_deletions(key, scope_id, created_at) SELECT OLD.thumb_r2_key, OLD.space_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE OLD.thumb_r2_key IS NOT NULL; END;
--> statement-breakpoint
CREATE TRIGGER data_store_insert AFTER INSERT ON data_items WHEN NEW.database_id IS NOT NULL BEGIN UPDATE data_store_tables SET root_count=root_count+1 WHERE table_id=NEW.database_id AND NEW.parent_id IS NULL AND NEW.deleted_at IS NULL; INSERT INTO data_store_changes(table_id,item_id,removed) SELECT NEW.database_id,NEW.id,0 WHERE EXISTS(SELECT 1 FROM database_definitions WHERE id=NEW.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_store_update AFTER UPDATE ON data_items WHEN NEW.database_id IS NOT NULL BEGIN INSERT INTO data_store_changes(table_id,item_id,removed) SELECT NEW.database_id,NEW.id,0 WHERE EXISTS(SELECT 1 FROM database_definitions WHERE id=NEW.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_store_move AFTER UPDATE ON data_items WHEN OLD.database_id IS NOT NULL AND OLD.database_id IS NOT NEW.database_id BEGIN INSERT INTO data_store_changes(table_id,item_id,removed) SELECT OLD.database_id,OLD.id,1 WHERE EXISTS(SELECT 1 FROM database_definitions WHERE id=OLD.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_store_delete AFTER DELETE ON data_items WHEN OLD.database_id IS NOT NULL BEGIN UPDATE data_store_tables SET root_count=root_count-1 WHERE table_id=OLD.database_id AND OLD.parent_id IS NULL AND OLD.deleted_at IS NULL; INSERT INTO data_store_changes(table_id,item_id,removed) SELECT OLD.database_id,OLD.id,1 WHERE EXISTS(SELECT 1 FROM database_definitions WHERE id=OLD.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_store_links_insert AFTER INSERT ON database_item_links BEGIN INSERT INTO data_store_changes(table_id,item_id) SELECT database_id,id FROM data_items WHERE id=NEW.item_id AND database_id IS NOT NULL AND EXISTS(SELECT 1 FROM database_definitions WHERE id=database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_store_links_delete AFTER DELETE ON database_item_links BEGIN INSERT INTO data_store_changes(table_id,item_id) SELECT database_id,id FROM data_items WHERE id=OLD.item_id AND database_id IS NOT NULL AND EXISTS(SELECT 1 FROM database_definitions WHERE id=database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_store_count AFTER UPDATE OF parent_id,database_id,deleted_at ON data_items BEGIN UPDATE data_store_tables SET root_count=root_count-1 WHERE table_id=OLD.database_id AND OLD.parent_id IS NULL AND OLD.deleted_at IS NULL; UPDATE data_store_tables SET root_count=root_count+1 WHERE table_id=NEW.database_id AND NEW.parent_id IS NULL AND NEW.deleted_at IS NULL; END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_page_insert AFTER INSERT ON data_store_changes BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=(SELECT store_id FROM data_store_tables WHERE table_id=NEW.table_id); END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_page_delete AFTER DELETE ON data_store_changes BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=(SELECT store_id FROM data_store_tables WHERE table_id=OLD.table_id); END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_field_insert AFTER INSERT ON database_fields BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=(SELECT store_id FROM data_store_tables WHERE table_id=NEW.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_field_update AFTER UPDATE ON database_fields BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=(SELECT store_id FROM data_store_tables WHERE table_id=NEW.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_field_delete AFTER DELETE ON database_fields BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=(SELECT store_id FROM data_store_tables WHERE table_id=OLD.database_id); END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_table_insert AFTER INSERT ON data_store_tables BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=NEW.store_id; END;
--> statement-breakpoint
CREATE TRIGGER data_catalog_table_delete AFTER DELETE ON data_store_tables BEGIN UPDATE data_stores SET catalog_revision=lower(hex(randomblob(16))) WHERE id=OLD.store_id; END;

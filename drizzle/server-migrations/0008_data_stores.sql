-- Written by scripts/generate-migration.mjs from drizzle/schema.ts. Rerun it; do not edit.
-- New: data_store_changes, data_store_tables, data_stores
CREATE TABLE `data_store_changes` ( `seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `table_id` text NOT NULL, `item_id` text NOT NULL, `patch` text, `removed` integer DEFAULT 0 NOT NULL, FOREIGN KEY (`table_id`) REFERENCES `database_definitions`(`id`) ON UPDATE no action ON DELETE cascade );
--> statement-breakpoint
CREATE TABLE `data_stores` ( `id` text PRIMARY KEY NOT NULL, `storage_key` text NOT NULL, `catalog_revision` text DEFAULT 'initial' NOT NULL );
--> statement-breakpoint
CREATE TABLE `data_store_tables` ( `root_count` integer DEFAULT 0 NOT NULL, `table_id` text PRIMARY KEY NOT NULL, `store_id` text NOT NULL, FOREIGN KEY (`table_id`) REFERENCES `database_definitions`(`id`) ON UPDATE no action ON DELETE cascade, FOREIGN KEY (`store_id`) REFERENCES `data_stores`(`id`) ON UPDATE no action ON DELETE cascade );
--> statement-breakpoint
CREATE INDEX `data_items_table_id_idx` ON `data_items` (`database_id`,`id`);
--> statement-breakpoint
CREATE INDEX `data_items_nested_idx` ON `data_items` (`database_id`,`parent_id`) WHERE "data_items"."parent_id" is not null;
--> statement-breakpoint
CREATE INDEX `data_store_changes_pending` ON `data_store_changes` (`table_id`,`seq`);
--> statement-breakpoint
CREATE INDEX `data_store_tables_store` ON `data_store_tables` (`store_id`);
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

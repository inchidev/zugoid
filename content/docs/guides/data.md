---
title: Data
description: Keep pages, database records and canvases together, with nested pages and properties.
order: 7
---

**Data** in the rail holds a Server's shared knowledge: pages, Databases and Canvases. Pages and Canvases are **Items**. A record lives in its table. Adding page content gives it an Item with the same ID, so links keep working. Everything stays inside one Server and its Space. Tasks keep their own workflow.

## Databases

Choose **New database** to create a database and its first table. Use **Add table** above the saved views to add a related table. For example, create **Projects**, add **Assets** and give Assets a **Relation** field that points to Projects. Each table has its own fields, views and access grants.

Add fields with **+** in the header. Every record has a **Title** and can also have formatted content and pages inside it. Apps bind to a saved view and its allowed fields. Agents and MCP clients use `list_tables` to discover accessible tables and their `storeId`. Pass that ID to `create_table` to add a table to the same database. Use the table's own `id` as `databaseId` for record operations.

| Field | Holds |
| --- | --- |
| **Text**, **Number**, **Checkbox**, **Date** | A line of text, an amount, done or not, one day |
| **Select**, **Multi-select** | One option, or any number of options, from the field's list |
| **URL**, **Email**, **Phone** | An address you can open, write to or call from the record |
| **Person** | Members of this Server |
| **Relation** | Records of a Database, this one included; a link opens the record |

- Fill any cell in the last row to add a record. If you start with a property, the record is called **Untitled** until you edit its title. **Record** takes you to the last row in the table.
- Click a cell to edit it. **Open** on a row, or a card in any other view, opens its property panel. Choose **Open page** to edit the same Item's content and child pages.
- **Filter**, **Sort** and **Properties** above the table change the current view as you set them. Saved views keep their own filters, sort and shown fields; **View settings** has them all in one place.
- Views come as a **Table**, **Board** grouped by a Select field, **Calendar** on a Date field, **List** or **Gallery** of cards.
- **Search** filters the current view.
- Archive a Database you no longer use. **Archived databases** lists them for restoring.

## Import a large catalog

Keep model files in file storage. Each row can hold the model's title, format, triangle count and file key. Use **Search** in the table to find these rows. Server-wide page searches cover Items.

The repository includes a streaming importer for Node.js 24. Use a Server MCP token with `data:write` in the `ZUGOID_MCP_TOKEN` environment variable. Set `ZUGOID_SPACE_ID` to select a Space if needed. Each line in the input file is a JSON record. Use field IDs from the destination table as keys.

```json
{"title":"Oak chair","values":{"format-field-id":"glb","triangles-field-id":12400}}
```

Run a preview, then repeat with `--commit` to write.

```sh
node scripts/import-data.mjs https://team.example.com TABLE_ID models-2026 models.ndjson
node scripts/import-data.mjs https://team.example.com TABLE_ID models-2026 models.ndjson --commit
```

The importer sends one batch at a time and waits at least 125 milliseconds between request starts. Increase `ZUGOID_IMPORT_INTERVAL_MS` on a busy VPS. Each batch of up to 1,000 rows commits together. Earlier batches remain committed if a later one fails. To retry, run the same command with the same account, import ID and unchanged file. Reusing a batch ID for different rows is rejected. Use a fresh import ID for a new dataset.

Agents and MCP clients can call `bulk_create_records` directly. Supply a stable `batchId` and omit row request IDs for an atomic batch. Keep the validated batch below 2 MB. For individual results, supply a `requestId` on each row and omit `batchId` for up to 50 rows. Both modes default to preview.

## Pages

Create a page with **New page**; its title and formatted text save as you type. **Icon & cover** changes its appearance, **Page history** shows previous text versions, and **Add page** creates a page inside it. The sidebar shows nested pages. Navigation saves your draft first; an unsaved draft is protected when you close or reload the browser tab.

Use **Embed** in the page editor to insert a saved table view or a published App. An embedded table uses the original view's fields, filters, and sort. A person who can edit its records can change fields from the page. Embedded Apps use their published version and check the reader's existing access to the App and its data.

Use **Move** to choose a parent page or a Database. These are independent: an Item can be nested without belonging to a Database, and can belong to at most one Database. Its address, content, child pages, history, bookmarks and ordinary links stay with it when it moves.

Leaving a Database or choosing another one requires confirmation to remove the old property values and incoming/outgoing Relation links. Moving a page never grants access to it: readers must have access to its parent pages and its Database too.

Deleting a page moves it and its subtree out of view into **Trash**. Restore it from Data's Trash. A page whose parent or Database is still in Trash cannot be restored on its own.

## Canvases

A Canvas is an Item with a board of notes and text you can arrange and connect. Add cards with **Note** or **Text**, drag them into place and link two of them with **Connect**. It also has page notes, child pages, and the same **Move** control; its board stays with it when it joins a Database.

## Who can do what

Three Role permissions cover Data:

| Permission | Allows |
| --- | --- |
| **Read data** | Read authorized Databases, Items and Canvases |
| **Write data** | Create and edit pages and records |
| **Manage data** | Manage Databases, fields, Canvas structure, Item locations and Trash |

## Agents and MCP

An Agent whose Role and the person who asks both allow it can find tables with `list_tables`, read records with `read_records`, and edit properties with `create_record` and `update_record`. Multi-select, Person and Relation values are lists; `read_records` returns the titles of linked records alongside their IDs.

`list_items`, `get_item`, `create_item` and `update_item` work with page content, including Items in Databases. `move_item` changes their parent or Database, with explicit confirmation before removing old properties. An Agent's Role can be limited to chosen Databases, pages and Canvases; nesting does not bypass those limits.

MCP clients use the `data:read`, `data:write`, `data:manage`, `documents:read` and `documents:write` scopes. See [MCP](../agents/mcp.md).

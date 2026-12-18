# Portable Apps

An App in a Space has a stable URL, a mutable draft and a numbered series of deployments. A package contains the interface, its logical data contract, optional examples and optional Unot game sources. The installation owns the actual Views, role grants and optional invitation. Export returns the package alone. Renaming an installation leaves its URL and bindings alone.

In Apps create a draft, import a trusted .zugoid.json file and review its resources. Choose a table View for each resource or keep **New table**. Staging saves the package and provisions the new tables together in a new Data database. This writes the catalog even if you never publish. Existing tables are selected explicitly. No rows are copied. New tables added in a later staging transaction start another database. Manage them through Data, including backup and recovery.

Preview opens a sandbox with example rows and rejects mutations. Publish activates the saved draft for the selected roles. Old windows must reopen after deployment. Removing a role and saving a package draft revokes the live grant. New grants take effect on publish. Managers retain their ordinary App management access.

To roll back, select **Load into draft** in deployment history, preview and publish. This creates a higher deployment number, keeps the current tables and cannot expand field or operation grants. If incompatible, export and review the sources before staging. A changed View version blocks use until explicitly reviewed. Rolling back never rewrites records. Publishing older multiplayer sources makes a new version in Unot.

## Schema migration

Add a typed field to a resource in the next package. A table created by that App through **New table** can accept nullable fields through its default View. Staging shows the additions for review. Publishing commits their catalog entries in the same transaction as the version and its grants. Data materializes the physical columns when the table opens, including after a restore. Existing values stay in place and new values start empty.

Reusing a column requires the same name and type. Removing it from the manifest removes App access and keeps the data. For a rename or a type conversion, migrate the data explicitly through Data. Views supplied by the operator and tables created before ownership was tracked require manual schema changes. A stale draft cannot apply a migration.

## Package contract

See [the schema](../shared/app-package.ts) and [Finance](../examples/finance/package.mjs). The package has a stable product id, author version, format `zugoid-app-v2`, resources, and at least one of HTML or Unot multiplayer sources. The Server hashes validated JSON with SHA-256 and stores it through the same private file backend used for incremental backup. Integrity checks detect damaged bytes. A hash does not authenticate the author. Review code before installation and keep credentials and customer data out of all source and example fields.

Each resource has a key, label and ordered fields of type text, date, number or boolean. A read-only resource can also include select fields from an existing table View. Pick the View when importing. Field names and types are matched at staging and IDs pinned in the installation. Read is implicit. Every write action must be requested in the manifest. App access, current Data permissions, credential scopes and delegation all apply. A package does not inherit the legacy ability to read a View solely through an App role. Keep the legacy editor and Factory web-v1 for existing deployments. Staging a package replaces a legacy draft. Deployment history in the installer covers package releases only.

HTML runs inside an opaque-origin iframe with inline scripts, embedded images and styles. All packaged UI code runs in the browser. Do not rely on client code for enforcing constraints. Server functions run in the restricted interpreter below. Embed your client dependencies at build time. The Server injects a small API for the current deployment.

- `zugoid.preview` tells the UI whether to show examples.
- `await zugoid.call({})` lists resources, fields and allowed actions.
- `await zugoid.read('accounts', 1, 100)` returns records, total and nextPage. A page holds at most 100 rows. Each row has id, title, version and values keyed by manifest field name.
- `await zugoid.call({source:'accounts', action:'create', title:'Cash', requestId, values:{Currency:'EUR', Balance:100}})` returns an id. Generate a unique requestId per intended creation. Reuse it after a lost response. A conflicting retry is rejected. Keys are scoped to actor, installation and resource.
- Updates and trash require recordId and the current row version. They target detached Data rows inside the bound View. Use Data to edit attached pages. Trash requires Manage data and is reversible in Data. An old version conflicts after a successful mutation. Read again before retrying.

Use the same operations through Agent tools and inbound MCP. Start with `list_apps`, then `read_app` with appId and deployment. Add source for a page. Use `invoke_app` with those identifiers and the write arguments. MCP requires data:read plus data:write for mutations and data:manage for trash. Users and delegated Agents still need their own permissions and access to the App. A create receipt belongs to the Data store. The catalog audit log records calls separately. There is no transactional outbox across stores.

## Server handlers

Declare an optional `handlers` array in the package. Finance exposes `await zugoid.run('available', { currency: 'EUR' })`. An equivalent function looks like this.

```json
{
  "name": "available",
  "reads": ["accounts"],
  "code": "return data.accounts.filter(r => r.values.Currency === input.currency).reduce((n, r) => n + (r.values.Balance ?? 0) - (r.values.Reserve ?? 0), 0)"
}
```

The Server checks syntax on staging. Each invocation gets a new synchronous QuickJS context on both Workers and workerd. Only JSON crosses the boundary. The guest receives scalar input fields and projected rows from the named Views. It has no HTTP client, host bindings, credentials, file access or database connection. The interpreter limits guest heap to 4 MiB, stack to 128 KiB and execution to 100 interrupt intervals. Inputs over 512 KB, outputs over 64 KB and Views over 100 rows fail instead of silently truncating a calculation. Use paged reads for larger lists. The App HTTP request limit is 16 KB.

For a write, add `"write": { "source": "accounts", "action": "create" }` and declare the action on the resource. Return an object with title and values. Call `zugoid.call({handler, input, source, action, requestId})`. The host picks up the row ID, optimistic version or replay key from the caller and validates the resulting operation again. A handler grants no extra authority. Declared resource actions can also be called directly. Keep mandatory access controls in Data. Use read_app and invoke_app with the same handler and input through MCP or an Agent.

## Unot studios

1. Open the studio Server from Unot as the studio owner. Create an App in the Space with the managed Unot Studio Games connection. The platform supplies the studio credential. Guests need only an invitation.
2. Choose **Start from SDK**, enter an existing multiplayer draft ID and choose **Import draft**, or import a package like [Flux Basin](../examples/flux-basin). Loading the latest Unot version replaces local game edits in the draft.
3. Choose **Edit game** to change the title and the four SDK files. An Agent can read one file with get_app_draft and gameFile and update a standalone game with update_app_draft, revision and gameFiles. Stage changes and review them before publication.
4. **Publish to Unot** sends the title and game files to the studio’s Unot environment. The Server checks the base version, sends only changed files on updates, and reads back the exact sources and invitation before activating the local deployment. A different remote edit stops publication. Import the latest version and reconcile changes. Republishing unchanged sources reuses a valid invitation or renews an expired one.

The App holds authoring history and local roles. Unot builds the game and runs its authoritative room. Guests use a private link for up to seven days. Removing a local role cannot revoke a link someone already copied. The game remains outside the public catalog. A failed network or local commit after a remote save may leave a private version on Unot. Import that draft by ID to recover it.

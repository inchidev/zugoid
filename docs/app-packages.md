# Portable Apps

An App in a Space has a stable URL, a mutable draft and a numbered series of deployments. A package contains the interface, its logical data contract, optional examples and optional Unot game sources. The installation owns the actual Views, role grants and optional invitation. Export returns the package alone. Renaming an installation leaves its URL and bindings alone.

In Apps create a draft, import a trusted .zugoid.json file and review its resources. Choose a table View for each resource or keep **New table**. Staging saves the package and provisions the new tables together in a new Data database. This writes the catalog even if you never publish. Existing tables are selected explicitly. No rows are copied. New tables added in a later staging transaction start another database. Manage them through Data, including backup and recovery.

Preview opens a sandbox with example rows and rejects mutations. Publish activates the saved draft for the selected roles. Old windows must reopen after deployment. Removing a role and saving a package draft revokes the live grant. New grants take effect on publish. Managers retain their ordinary App management access.

To roll back, select **Load into draft** in deployment history, preview and publish. This creates a higher deployment number, keeps the current tables and cannot expand field or operation grants. If incompatible, export and review the sources before staging. A changed View version blocks use until explicitly reviewed. Schema changes are manual in Data. Rolling back never rewrites records. Returning to an older multiplayer build requires a current invitation for those exact bytes.

## Package contract

See [the schema](../shared/app-package.ts) and [Finance](../examples/finance/package.mjs). The package has a stable product id, author version, format `zugoid-app-v2`, resources, and at least one of HTML or Unot multiplayer sources. The Server hashes validated JSON with SHA-256 and stores it through the same private file backend used for incremental backup. Integrity checks detect damaged bytes. A hash does not authenticate the author. Review code before installation and keep credentials and customer data out of all source and example fields.

Each resource has a key, label and ordered fields of type text, date, number or boolean. Field names and types are matched at staging and IDs pinned in the installation. Read is implicit. Every write action must be requested in the manifest. App access, current Data permissions, credential scopes and delegation all apply. A package does not inherit the legacy ability to read a View solely through an App role. Keep the legacy editor and Factory web-v1 for existing deployments. Staging a package replaces a legacy draft. Deployment history in the installer covers package releases only.

HTML runs inside an opaque-origin iframe with inline scripts, embedded images and styles. All packaged UI code runs in the browser. Do not rely on client code for enforcing constraints. No arbitrary Worker, shell or database expression runs on the Server. Embed your client dependencies at build time. The Server injects a small API for the current deployment.

- `zugoid.preview` tells the UI whether to show examples.
- `await zugoid.call({})` lists resources, fields and allowed actions.
- `await zugoid.read('accounts', 1, 100)` returns records, total and nextPage. A page holds at most 100 rows. Each row has id, title, version and values keyed by manifest field name.
- `await zugoid.call({source:'accounts', action:'create', title:'Cash', requestId, values:{Currency:'EUR', Balance:100}})` returns an id. Generate a unique requestId per intended creation. Reuse it after a lost response. A conflicting retry is rejected. Keys are scoped to actor, installation and resource.
- Updates and trash require recordId and the current row version. They target detached Data rows inside the bound View. Use Data to edit attached pages. Trash requires Manage data and is reversible in Data. An old version conflicts after a successful mutation. Read again before retrying.

Use the same operations through Agent tools and inbound MCP. Start with `list_apps`, then `read_app` with appId and deployment. Add source for a page. Use `invoke_app` with those identifiers and the write arguments. MCP requires data:read plus data:write for mutations and data:manage for trash. Users and delegated Agents still need their own permissions and access to the App. A create receipt belongs to the Data store. The catalog audit log records calls separately. There is no transactional outbox across stores.

## Unot dev

Build the [Flux Basin](../examples/flux-basin) example with Node 24. Install it as a draft, export that package and use the adapter locally with a personal Unot dev games credential in UNOT_DEV_TOKEN. The command writes a private invitation to stdout. Store the receipt outside the repository.

```sh
node examples/flux-basin/package.mjs /tmp/flux.zugoid.json
node scripts/unot-app.mjs /tmp/flux.zugoid.json
```

For a new version append the existing draft ID and base version. The adapter reads the SDK, checks the previous version, sends only changed game files and title, then compares the saved sources. Paste the receipt JSON under **Review sources**, stage and publish. The installer checks the digest, expiry, dev host and game version. Receipts are manager-supplied metadata, not signed proof of provenance.

Unot runs the authoritative room and client on its own platform. Anyone with the invite can join until it expires. Removing a Zugoid role cannot invalidate an already copied invite. Private matches have no persistent player storage. They are separate from Studio Factory builds, public distribution and the Server's own data. The game uses the SDK input clock, local prediction and remote interpolation with a projected 3D arena. Keyboard controls are WASD or arrows. Touch controls use the SDK move pad.

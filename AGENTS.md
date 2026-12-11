# Zugoid (zugoid.com)

Source-available software under the Business Source License 1.1 (each version turns Apache 2.0 after four years): one workspace for a team and its AI agents. Nuxt 4, Pinia, TanStack Query, Workers/celld, D1, R2, Durable Objects.

## Two repositories

| Repository | Holds | Ships |
| --- | --- | --- |
| `inchidev/zugoid` (this one, public source) | The Server and its Client (`app`, `server`, `workers`, `shared`, `drizzle`), packages including `deployment-core`, native apps, the user docs text in `content` and `docs/release-notes` | Immutable releases only |
| `inchidev/zugoid-cloud` (private) | One Worker for all of zugoid.com: landing, pricing, subscriptions and billing, accounts, `/create`, release delivery to subscribed accounts, Docs, Changelog. Beside it, `@zugoidbot` and Platform, which makes hosted Servers | From its own `main` |

The Docs text lives here because it describes this code, and it reaches zugoid.com/docs only through a release, pinned as `zugoidRelease` in `zugoid-cloud`. Prices and plans live only in `zugoid-cloud`: the Docs link to [Pricing](https://zugoid.com/pricing) and never quote them. Say what works today plainly, and mark the native apps as coming. Zugoid hosts a Server only as described under **Hosted Servers** below; every other Server runs in its operator's own provider account.

This repository deploys nothing of ours. Its code is public to read and audit; production use is governed by [LICENSE](LICENSE).

## Working rules

- A Server is one organization. It owns its Accounts, login, sessions, Worker, D1 database, private files bucket and Durable Objects. Its persistent UUIDv4 is its only Server ID.
- A Space is a department of one Server, with one sign-in and shared people. It is not a boundary between strangers: that is a Server.
- A Client is served only by its own Server. It is framed only by sites its Owner lists in Server settings → Appearance: Server CSP is `frame-ancestors 'self'` plus those exact `https` origins, and the MCP consent page stays `'none'`. Signing in inside a frame needs the Server on a subdomain of that site, since the session cookie stays `SameSite=Lax`. Going to another Server is an ordinary page load.
- Server authorization, removals and roles stay local. Any external identity provider, including a zugoid.com account, must link explicitly; never grant access by email matching.
- A Server a partner's platform made (`PARTNER_SIGNIN_KEY`) takes the partner's word on who belongs: a signed one-use ticket signs a person in, linked by the partner's id for them, and a removal ticket takes them out. The partner's owner becomes the Owner on first open; other roles stay local, and the Owner is never changed by a ticket.
- An Account is a username and password; email is optional and counts for sign-in and reset only once verified. Read the address through `accountEmail()`: an Account without one holds a placeholder that must never leave the Server.
- DM stays inside a Server.
- Keep backup destinations separate from live file buckets. Never delete backup buckets with Servers.
- The Server schema starts at `drizzle/server-migrations/0000_baseline.sql` with marker `server-v2`, for fresh databases only. Unreleased schema is rewritten in place, so one release adds at most one migration. Merged released SQL and published tags and assets are immutable.
- `drizzle/schema.ts` is the source of the tables. While the baseline is unreleased, change it and run `pnpm db:baseline`, which rewrites `0000_baseline.sql` from the schema plus `drizzle/baseline-indexes.sql` (expression indexes) and `drizzle/baseline-custom.sql` (search, triggers, seed rows). After a release, keep changing the same three files and run `pnpm db:generate --name <words>`: it rewrites the release's one migration from the released schema to a fresh baseline's. On D1 a table is rebuilt only together with every table that references it: D1 ignores `PRAGMA foreign_keys = OFF` in a migration, so a plain `DROP TABLE` deletes the rows below it. Keep allowed values (statuses, kinds) in Zod and TypeScript, not in a CHECK, since a new value would rebuild the table on every Server. `pnpm db:schema:check` fails if schema and migrations disagree.
- Keep personal targets and credentials in ignored files. Verify the target checkout and Git remote before mutations.
- On desktop, align the account panel with the message input row. Use the shared footer row height and bottom gap so the input and account panel line up before the composer grows.
- Changes go through focused PRs to `main`. Only a merged PR labelled `release` that raises the shared version publishes artifacts.
- **Server installation and updates** upload only a published, checksum-verified release, never unreleased or locally built code: from `/create` through the customer's own browser-bound OAuth grant, or from a Server with its Owner's consent. zugoid.com delivers a release only to an account whose subscription covers that Server. Customers need neither Git nor GitHub. Recommend, never require, a separate Cloudflare account per Server.
- **Hosted Servers.** Zugoid hosts Servers in two cases only: Servers of a partner product (under the partner's brand, through `PARTNER_SIGNIN_KEY` above), and Personal Servers, each opened from Telegram through `@zugoidbot` for one person. Platform in `zugoid-cloud` makes them on Workers for Platforms in a Cloudflare account kept for hosted Servers alone, never in the zugoid.com Worker or another of Inchi's accounts, so a complaint about one Server reaches nothing else. A hosted Server is an ordinary Server: the same published release, its own D1, R2, Durable Objects, secrets and Accounts, and Zugoid never reads its contents. Platform sets fixed limits on it instead of a meter (storage, no Compute, models on the person's own key). A Personal Server is free while one person uses it; Agents do not count, and a second person makes it a team Server with its subscription. Its Owner can move it to their own Cloudflare account through a verified backup restored by `/create` (coming).
- **Zugoid sells one subscription per Server.** One flat monthly price per Server, the same whatever it holds or does; a Server runs in production free for its first 30 days, and development and testing are always free. On a Server its operator runs, everything it uses (Workers, D1, R2, Containers or the operator's VPS, mail, models, calls) stays in the operator's own provider account and is paid there. Zugoid resells no compute or model, and a hosted Server's limits are fixed, never metered. Subscriptions and billing live only in `zugoid-cloud`. Never add a price per Space, person, Agent, message, Source or feature, never meter use, and never cap how many people or Agents work at once on a Server with its subscription. One person on a Personal Server is the condition of its free tier, not a price per person.
- **A Server without a subscription keeps working.** Never lock people out of their data or stop a running Server for licensing. The levers are the license and updates: zugoid.com offers no new release for an uncovered Server, and the Server's update check says so to its Owner in plain words. Never add a license key, a feature that turns off, or a kill switch to the Server.
- **Portal** shares a Mac window into a conversation. The Server relays signalling and hands out keys; what a guest may see or do is enforced on the host's Mac, and a Server page may only ask for it. Relay protocol v1 (one guest) must keep working; v2 (several viewers through a Realtime SFU) is spoken only when the host offers it and the Server has an SFU app. Every SFU call is made by the Portal's Durable Object, one at a time per SFU session, and the SFU app's secret, like the TURN key, never leaves the Server. The guest page is PartyPortal's `web/guest.html`, copied with `scripts/sync-portal-guest.mjs`.

## Guides

- [Product language](CONTEXT.md): canonical terms.
- [Releases](docs/releases.md): shared version, release PR and publication.
- [Deployment](docs/deployment.md): Server boundaries, domains and credentials.
- [Local development](docs/local-development.md): running the Server and Client.

# Space Kits

A Kit is a portable JSON file for a team of Agents and private channels. The Server Owner opens Server settings → Spaces, selects the active Space they belong to and chooses **Import Kit**. Choose a configured model with tools. Inspect all Agent instructions, Role permissions, channel membership and the digest. Local files have no verified publisher identity. Only use files you trust.

A Kit creates dedicated Roles and Policies. It never adopts a Role, Agent or channel by display name. A private channel includes the installing Owner and the requested Agents. Membership permits reading and a Role with sendMessages permits posting. Manually imported Agents start paused and answer only the Owner or people with Agent access once activated. To start one, review it in Agents. A partner provisioning its own Server can explicitly approve activation for the exact reviewed package on first creation.

**Versions** exports the original manifest of a revision. Local edits, model bindings, credentials, messages and files stay on the Server. Import a newer version to update the same Kit. If only the local field changed it stays local. If the author and the local operator changed it differently the operation stops. Resolve the conflict locally and review again. A restore is a new revision and preserves local edits by the same rules. It cannot undo past Agent activity. Paused Agents stay paused and revoked access is never silently restored.

## Example file

```json
{
  "format": "zugoid-kit-v1",
  "publisher": "example.org",
  "id": "review",
  "version": "1.0.0",
  "requires": { "features": ["kits.core.v1"] },
  "inputs": [
    { "key": "model", "kind": "model", "tools": true },
    { "key": "reviewer", "kind": "localRole", "permissions": ["sendMessages"] }
  ],
  "resources": [
    { "key": "desk", "kind": "channel", "name": "review", "visibility": "private", "topic": "Review work" },
    { "key": "critic", "kind": "agent", "name": "Reviewer", "instructions": "Check assets", "roleRef": "reviewer", "modelRef": "model" }
  ],
  "requestedAccess": [{ "subjectRef": "critic", "targetRef": "desk", "actions": ["read"] }]
}
```

## Server API

Use an Owner session with the selected Space in `x-zugoid-space`. Submit JSON to `POST /api/kits` with one action.

| Action | Fields and result |
| --- | --- |
| list | Current versions and model bindings in this Space |
| plan | Supply `manifest` as a JSON string, a local `model`, optional `activate` and optional `rollback`. This returns the planned changes, digest and five-minute confirmation without writing. |
| apply | Repeat the intent with the returned `confirmation` and a new UUID `requestId`. Reuse it after a lost reply. A mismatched intent or stale plan fails. |
| history | Supply `publisher` and `id` for the revision history. |
| export | Supply `publisher`, `id` and `revision`. Use that manifest with `rollback` for a previous release. |

The release digest covers UTF-8 JSON in field order without insignificant whitespace. Keep keys and arrays stable and raise the numeric major.minor.patch version for each new digest. Each Space can have one copy per publisher and Kit ID. The initial format supports one local tool model, up to four Agents and eight resources in total. Updates support names, channel topics and Agent instructions. Structural and permission changes require separate review outside this updater. App packages, task templates, arbitrary scripts and stored data are outside this format.

A Factory client selects an Agent on `thread` and `send` with `agent: { publisher, id, key }`. Resolution uses the authorized Project’s Space and the recorded Kit bindings. No Agent is selected by name.

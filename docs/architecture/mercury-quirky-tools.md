# Mercury M07: Quirky tools and exact-change approval

**Mercury supervisors read Quirky and propose changes; only your answer to the exact proposal changes anything.** Quirky serves its own MCP endpoint to each Mercury profile, offers only that role's tools, pins each one in the session's execution policy, and applies a proposal only through the domain service that owns the record, after you approve that proposal's digest. Production use still waits on the signed release pin described in [`mercury-managed-runtime.md`](./mercury-managed-runtime.md).

This record is for whoever adds resources to the bridge (#1002 for pipelines, settings, bots and automations, #1004 for memory and skills). The code is in [`src/main/mercury-tools/`](../../src/main/mercury-tools/).

## How a call is authorized

Each check below is independent, so passing one never skips another.

1. **Endpoint.** Quirky runs a Streamable HTTP MCP server on `127.0.0.1` and writes `mcp-endpoint.json` (`{url, token}`, mode 0600) into each profile's data folder. The URL path and bearer token name one profile, and a request with a browser `Origin` or a foreign `Host` is refused.
2. **Grant.** The chat's policy grants each tool as `mcp__<name>` from `mcp:profile` with the digest of the definition the owner offers ([`mercury-tool-catalog.ts`](../../src/main/mercury-tools/mercury-tool-catalog.ts)). The supervisor adapter composes it at attach. A bind counts only if the owner offers exactly those tools with those digests and lists no MCP tool the grant never named (`mercuryInventoryMatches`), so a changed schema, a missing tool or an unexpected server tool leaves the chat unavailable.
3. **Caller.** The pinned gateway names no session on an MCP call. Quirky acts for a call only when exactly one chat of the token's profile has a turn Quirky dispatched and hasn't seen end (`MercuryToolTurns`), and no other chat of that profile has work the owner may still be running, such as a turn from before a restart. With no such chat the call is `no_turn`, and otherwise it is `session_ambiguous`. That chat is then resolved again through the Avatar or Bot runtime, and a chat that no longer runs on that profile is `session_revoked`. The owner runs in required policy mode, so only sessions Quirky bound run turns at all, and a turn Quirky didn't dispatch resolves to no chat, so unattended work can't use Quirky tools. Nothing in the call's arguments names the caller.
4. **Scope.** Each chat has a scope from its runtime: review chats `none`, channel chats `read`, your own chats `propose`. Reads go through the Avatar or Bot gate, which keeps its own caller, rule and host checks. The catalog lists gate verbs only when their effect is `read`, and never `verbs.find` or `avatar.check`.

A native gateway approval of an `mcp__quirky_*` call only lets the call reach Quirky. A proposal still needs its own approval in Quirky.

## Proposals

A proposal tool validates its args with the domain's own schema, plans the change from fresh state, and writes an immutable record to `<user data>/mercury/quirky-proposals.db`: actor, chat, target, operation, base revision, exact payload, digest, the lines you will see, status and expiry. Database triggers refuse any edit to that content and any delete. The status moves only by compare-and-set, and the audit journal is append-only.

The digest is `sha256` over canonical JSON of `{version: 1, actor, operation, target, baseRevision, payload, restoreOf}`. An open proposal with the same digest refuses a second one (`duplicate_proposal`).

The hold is the Avatar floor's verified hold on the proposing chat, with a request id derived from the proposal id. Desktop and phone show the same card, an old client can't approve it, a restart re-opens the same card, and a bot's proposal also becomes a Needs you row. The first answer commits. Approval then moves the proposal from `pending` to `approving` only if it still has that digest, so a second answer finds it decided and applies nothing.

At the write boundary the operation rechecks the payload against its schema, the proposer's permission and the base revision before its first await:

| Outcome    | When                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| `applied`  | The revision matched. Quirky journals the new revision and a rollback snapshot that no model can read           |
| `stale`    | The record moved during review. The outcome carries the current revision and a fresh diff                       |
| `refused`  | The proposer lost the right (its bot was deleted, or its engine is no longer Mercury), or the payload fails now |
| `rejected` | You declined                                                                                                    |
| `expired`  | No answer within 600 s, or an answer after that                                                                 |

`quirky_proposal_retry` proposes a closed proposal again against the record as it is now, and `quirky_proposal_restore` proposes returning an applied one to its rollback snapshot. Both need a new approval.

## Adding a resource

Implement `MercuryProposalOperation` or `MercuryResourceRead` from [`mercury-tool-contract.ts`](../../src/main/mercury-tools/mercury-tool-contract.ts) and register it in `buildHost` in [`mercury-tool-host.ts`](../../src/main/mercury-tools/mercury-tool-host.ts). [`mercury-bot-resource.ts`](../../src/main/mercury-tools/mercury-bot-resource.ts) is the worked example: a bot's name, instructions and channels, with channel changes listed as permission changes, and `model` and `reviewSource` refused as sensitive fields that only Bot settings changes.

- `args` is the domain's validation schema plus `baseRevision`. Never take a path, a method name or a free-form patch.
- A revision is opaque to the bridge and must move on any write to the record. The bot uses `rev:<sha256 of the stored record>`.
- `payload` must be canonical JSON: strings, booleans, integers, arrays and objects.
- `apply` calls the same service the owner's own UI calls, and does every check before its first await.
- Adding or changing a tool changes the catalog's digests. The grant revision is `2`; raise `MERCURY_TOOL_GRANT_REVISION` if a running Quirky could hold an older catalog for the same profile.

## Verifying changes

[`mercury-tools.yml`](../../.github/workflows/mercury-tools.yml) runs the bridge, proposal and catalog suites, and [`mercury-tools-real-gateway.test.ts`](../../src/main/mercury-tools/mercury-tools-real-gateway.test.ts) against the pinned, digest-checked gateway with a deterministic loopback model. The real-owner cases cover the composed grant binding, a gate read as the dispatched chat, an undispatched turn refused, a native approval followed by a held and then applied proposal, a stale retry, malformed model arguments, an empty-tool session that never reaches the bridge, an unexpected server tool, and a wrong token.

## Known limits

- One profile's concurrent turns can't call Quirky tools, because the gateway doesn't say which chat called. This needs a session identity on MCP calls from the fork.
- The bridge runs where the Mercury supervisor runs. A remote execution host gets no grant until it serves its own bridge, so its chats keep the empty inventory.

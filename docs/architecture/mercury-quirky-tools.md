# Mercury M07: Quirky tools and exact-change approval

**Mercury supervisors read Quirky and propose changes; only your answer to the exact proposal changes anything.** Quirky serves its own MCP endpoint to each Mercury profile and offers each chat only the tools its scope allows, pinned in that chat's execution policy. It acts on a call only when the call carries the authenticated session, policy and turn of a bind Quirky made, and it applies a proposal only through the domain service that owns the record, after you approve that proposal's digest.

**The bridge is off for every owner whose lease didn't negotiate `mcp-session-binding-v1` with every header the bridge checks.** The binder reads only `lease.runtime`, the capabilities the owner's readiness proof validated (`mercuryOwnerBindsToolSessions`), never what the owner advertises later. The legacy build `3ad08969` binds no MCP session, so a chat on it binds the empty grant and no request can reach the bridge. The combined build `9e6366c` binds them and has all nine refusals. For the signed release, see [`mercury-managed-runtime.md`](./mercury-managed-runtime.md).

This record is for whoever adds resources to the bridge (#1002 for pipelines, settings, bots and automations, #1004 for memory and skills). The code is in [`src/main/mercury-tools/`](../../src/main/mercury-tools/).

## How a call is authorized

Each check below is independent, so passing one never skips another.

1. **Endpoint.** Quirky runs a Streamable HTTP MCP server on `127.0.0.1` and writes `mcp-endpoint.json` (`{url, token}`, mode 0600) into the profile's data folder. The path and bearer token name one profile and one owner instance; a new instance gets a new token, and quit removes every endpoint file. A request with a browser `Origin` or a foreign `Host` is refused.
2. **Bind.** Each policy bind of a chat ([`mercury-tool-binder.ts`](../../src/main/mercury-tools/mercury-tool-binder.ts)) gets the chat's scoped grant at a rising revision, each tool pinned as `mcp__<name>` from `mcp:profile` with its schema digest. It also gets a fresh 256-bit capability, sent as `session.policy.bind`'s `mcp_session` and registered with the bridge before the bind as a digest only. The bind counts only if the report proves the exact policy, offers exactly the granted tools with those digests and no other MCP tool (`mercuryInventoryMatches`), and echoes the endpoint under `mcp_session`. Anything else revokes the capability. A newer proven bind of the chat, the chat closing, or the profile's endpoint going all revoke it too, and a capability is never accepted twice. Opening a closed chat again while its connection is still up makes a new bind, also when it was last bound without tools because no runtime named it then.
3. **Request.** Every request must carry `Mercury-Session`, `Mercury-Policy-Digest` and `Mercury-Session-Capability` naming one live binding on that profile. Without them it gets 403. While the binding is unproven, only `initialize`, notifications and `tools/list` work, and `tools/list` lists only that binding's tools.
4. **Call.** `tools/call` also needs `Mercury-Turn`, an admitted turn of the bound chat that Quirky dispatched (`MercuryToolTurns`). If the call beats the receipt, the bridge waits up to 10 s for that exact id while the send is in flight, and never takes another turn's. It also needs a 32-hex `Mercury-Call`, which is single use per turn, and `Mercury-Call-Origin`. Only `interactive` may propose; `unattended` and `delegated` may only read. The owner's header alone never counts as `interactive`: the turn must also be one Quirky recorded you sending, so a turn with no record, or with an unattended one, may only read (`origin_unconfirmed`). The chat is then resolved again through the Avatar or Bot runtime, and its scope is the narrower of the bound one and the current one. Nothing in the arguments names the caller.
5. **Scope.** Review chats get `none`, channel chats `read`, and your own chats `propose`. Reads go through the Avatar or Bot gate, which keeps its own caller, rule and host checks; gate verbs are listed only when their effect is `read`, and never `verbs.find` or `avatar.check`.

A native gateway approval of an `mcp__quirky_*` call only lets the call reach Quirky. A proposal still needs its own approval in Quirky.

## Proposals

A proposal tool validates its args with the domain's own schema, plans the change from fresh state, and writes an immutable record to `<user data>/mercury/quirky-proposals.db`: actor, chat, target, operation, base revision, exact payload, digest, the lines you will see, status and expiry. Database triggers refuse any edit to that content and any delete. The status moves only by compare-and-set, and the audit journal is append-only. The digest is `sha256` over canonical JSON of `{version: 1, actor, operation, target, baseRevision, payload, restoreOf}`, and an open proposal with the same digest refuses a second one.

The hold is the Avatar floor's verified hold on the proposing chat, with a request id derived from the proposal id. Desktop and phone show the same card, an old client can't approve it, a restart re-opens the same card, a card whose 600 s ran out while Quirky was closed times out at the next start, and a bot's proposal also becomes a Needs you row. The first answer commits, and approval moves the proposal from `pending` to `approving` only if it still has that digest, so a second answer applies nothing. A proposal still `approving` when Quirky stopped is marked `failed` at the next start.

The operation rechecks the payload and the proposer's permission, then checks the revision and permission again inside the domain's serialized write, as a guard between its read and its save:

| Outcome    | When                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| `applied`  | The write happened. Quirky journals the new revision and a rollback snapshot that no model can read                 |
| `stale`    | The record moved during review, even inside the write. The outcome carries the current revision and a fresh diff    |
| `refused`  | The proposer lost the right (its bot was deleted, or its engine is no longer Mercury), or the change would widen it |
| `rejected` | You declined                                                                                                        |
| `expired`  | No answer within 600 s, or an answer after that                                                                     |

`quirky_proposal_retry` proposes a closed proposal again against the record as it is now, and `quirky_proposal_restore` proposes returning an applied one to its rollback snapshot. Both need a new approval.

## Adding a resource

Add one registration line per resource to `buildHost` in [`mercury-tool-host.ts`](../../src/main/mercury-tools/mercury-tool-host.ts), implementing `MercuryProposalOperation` or `MercuryResourceRead` from [`mercury-tool-contract.ts`](../../src/main/mercury-tools/mercury-tool-contract.ts). Leave the catalog, bridge, binder and turns to #1001. [`mercury-bot-resource.ts`](../../src/main/mercury-tools/mercury-bot-resource.ts) is the worked example:

- `bot_update` renames a bot or removes channels. A proposal can't add a channel.
- `bot_instructions` becomes a pending SOUL.md edit you apply in Bot settings.
- `model` and `reviewSource` are sensitive fields that only Bot settings changes.

The rules for a new resource:

- Take identity, profile and bot from the `MercuryToolCaller`, never from args. Args are the domain's validation schema plus `baseRevision`; never a path, a method name or a free-form patch.
- A revision is opaque to the bridge and must move on any write to the record. The bot uses `rev:<sha256 of the stored record>`.
- `payload` must be canonical JSON: strings, booleans, integers, arrays and objects.
- `apply` calls the service the owner's own UI calls, and checks the revision and the permission inside that service's write, not before an await.

## Pipelines, settings, bots and automations

These are the Avatar's resources from #1002, registered through [`mercury-editing-resources.ts`](../../src/main/mercury-tools/mercury-editing-resources.ts) with the port each domain's registration binds. Bots get none of them: a bot edits only itself, through `bot_update` and `bot_instructions`.

| Resource    | Reads and proposals                                                              | Kept for you                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Pipelines   | `pipeline_list`, `pipeline_get`; create, clone, edit, archive and unarchive      | New gate or skip commands (`executable_trust`). Dropping or archiving the only default for an issue kind without a `replacementId` |
| Settings    | `settings_get`; `settings_update` on the keys the Avatar's `settings.set` allows | Every other key, including any that holds a secret, a command or a permission (`sensitive_field`)                                  |
| Bots        | `bot_create`, `bot_schedule`, `bot_assign`                                       | Model, review repository, template, external channels and credentials. A schedule always lands unconfirmed                         |
| Automations | `automation_create`, `automation_update` on name, prompt and schedule            | Enabling, prechecks, agent arguments and launch overrides. A new automation is created paused                                      |

Each write checks its revision inside the domain's own write:

- **Pipelines** go through `PipelineStore.writeAt`, `archiveAt` and `unarchiveAt`, which compare the file's revision inside the store's serialized queue. Archived pipelines move to `pipelines/.archive/`, which the library listing and watcher ignore, and an archive that names a `replacementId` writes the replacement's new defaults in the same step. A run keeps the copy of the definition it started with, so no proposal changes a running workstream. `pipeline_get` reports which runs use the pipeline and whether their copy is still current.
- **Settings and automation edits** read, check and save synchronously in the runtime's own update. The revision covers only the fields a proposal may change, so an unrelated edit never stales it.
- **Bot schedules** run their guard inside `BotRuntime.proposeSchedule`, between its read and its save.
- **Creates** pick their id at plan time (a bot id, a pipeline id, an automation `creationKey`, an assignment id), so a resumed apply finds what it already made instead of making it again.

Assignments go through [`mercury-assignment-port.ts`](../../src/main/mercury-tools/mercury-assignment-port.ts), which #1005's durable store implements. Until it lands, the planned bot item is the assignment's only record.

## Plans

`quirky_plan_propose` turns up to 12 related proposals into one plan with one id, one approval card and a dependency order. Later items name what earlier ones create as `@key`, and an item that names a resource which already exists keeps it instead of proposing it again. That is how repository onboarding proposes only what is missing.

Each item stays an ordinary proposal, applied in order through its own write boundary:

- An item whose dependency didn't apply is `skipped`, and the items that don't depend on it still apply.
- An item planned against a resource an earlier item creates applies against the revision that item left.
- A plan Quirky stopped while applying resumes at the next start. Each operation's `recover` says whether its write already happened, so nothing is made twice.
- `quirky_proposal_retry` and `quirky_proposal_restore` work on single items and never revert the plan's other items.

Avatar settings on the desktop, and the Bots screen on the phone, show each plan and proposal: its progress, where every item landed, and the exact before and after you approved. Retry and Restore there open a new proposal, which waits for your approval like any other. Hosts advertise this history as `mercury-changes.v1`, and a client hides it on a host that doesn't.

## Verifying changes

[`mercury-real-owner.yml`](../../.github/workflows/mercury-real-owner.yml) runs the real tool bridge, plan, delegation and assignment suites alongside their regression tests. It checks all three pinned builds by digest and requires each real tool suite to report at least one case, with every case passing:

- **Combined** (`combined-unsigned-gateway.json`, fork `9e6366c`) runs through the runtime manager, with `MERCURY_REAL_GATEWAY_PIN` naming its pin and `testManifest` standing in for the signed manifest. The protocol cases run here: a bind proven on the binding the lease negotiated, a gate read as the dispatched turn, a native approval followed by a held and then applied proposal, a stale retry, malformed model arguments, and a read-only chat with no propose tool. The plan suite runs here too: one review for a grouped plan, a stop after the first item, and a resume that makes nothing twice.
- **Legacy** (`qualified-unsigned-gateway.json`, fork `3ad0896`) and **paired** (`paired-session-binding-gateway.json`, fork `12caa570`) each lack refusals Quirky requires, so the manager refuses them with `refused-capabilities` before any launch. The legacy owner then runs directly: its chat binds the empty grant, no endpoint is written, no tool reaches the bridge, and a forced MCP session fails to bind. The paired owner runs directly only to show its readiness negotiates the binding that the manager still keeps from use.

## Where the tools run

**Every Mercury chat runs on the desktop that runs Avatar and Bots, so the owner, the bridge and everything a call checks share one process, and gateway traffic never leaves `127.0.0.1`.** The gates, the bot store, the proposal store, the floor's holds, the recorded turns and the owner itself all live in that desktop's main process. Avatar and Bot homes are local folders, and a supervisor refuses a launch on any other host before it touches a profile.

Paired clients control that desktop-hosted supervisor. They never run a Mercury owner:

- **Your phone** sends a turn over the paired RPC path. `agentSession.send`, and an edit to a queued card, record it as yours only when the transport proves it's you, meaning the desktop window or your paired phone ([`mercury-owner-send-origin.ts`](../../src/main/runtime/rpc/methods/mercury-owner-send-origin.ts)). Send-now adds no record: a card runs as whoever queued or last edited it. That record is durable and claimed once, so it is what lets the turn propose, after a restart too ([spending limits](mercury-spend-limits.md#who-a-message-is-from)).
- **A paired desktop client, a CLI or another agent** can send turns too, but they're never recorded as yours, so those turns may only read.
- **Approval** goes through the floor's verified hold. `ask.answer` takes it only from the desktop window or a paired phone that renders verified holds. The first answer commits. A resend after reconnecting, or a second device answering at the same moment, finds the card already answered and applies nothing. A quit leaves a proposal's or plan's card open, and the next start waits on that same card until its 600 s run out, so a Yes given across a restart still applies once. What counts is when you answered, not when Quirky reads it: a Yes given in time still applies, even if nothing was waiting on the card, and a card that ran out is recorded as expired, never as your No.

Headless hosts (`quirky serve` and quirkyd) start no Avatar or Bots and bind no Mercury profiles, so they refuse every Mercury chat before an owner starts. A host advertises `mercury-tools.v1` only when the bots runtime, the floor's holds and a gate are bound in its own process. A client treats a host without it, including any older build, as running no Mercury chat with Quirky tools.

A read that names a paired host goes to that host: the gate sends it over the paired runtime connection, and refuses a host that isn't paired (`host_not_paired`). It never falls back to a workspace on this desktop.

Three suites prove this:

- [`mercury-paired-transport.test.ts`](../../src/main/mercury-tools/mercury-paired-transport.test.ts) pairs a phone and a desktop client with a real runtime server over E2EE. The phone's `agentSession.send` makes a turn that reads and proposes, and its one approval applies once across a reconnect and a resend. A paired desktop's turn, an ended turn and a revoked phone apply nothing.
- [`mercury-paired-approval.test.ts`](../../src/main/mercury-tools/mercury-paired-approval.test.ts) answers through the production dispatcher: simultaneous answers, a restart, and every caller that may not answer.
- The combined owner cases in `mercury-tools-real-gateway.test.ts` run against a real owner. A local script's turn may read but not propose. An ended turn and a replayed call id are refused at the bridge the owner bound, a read naming a paired host reaches the gate with that host, and an owner whose endpoint was revoked reads and proposes nothing.

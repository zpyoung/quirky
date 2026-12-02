# Workstreams: tech spec

**Status:** Reviewed (2026-12-01) · Logic spec: [logic.md](logic.md) · Mock: [mock/mock.html](mock/mock.html)

All paths are relative to the repo root. Feature code lives in `fork-workstreams` folders, following the other Quirky-owned features (`fork-loops`, `fork-ask-question-tool`, `fork-heimdall`).

## Architecture

([logic: Conceptual model](logic.md#conceptual-model))

Workstreams is a **host-owned record plus a supervisor**, layered on four things that already exist: the orchestration runtime (runs, worker dispatch, mailbox wake), agent launch and sessions, the public RPC gate, and the sidebar/right-panel/chat UI.

- **Main process, owning host** (`src/main/fork-workstreams/`):
  - `WorkstreamStore` persists one JSON file per workstream.
  - `WorkstreamService` holds the domain rules: create, members, branch allocation, todos, activity, close, reopen.
  - `WorkstreamSupervisor` watches the orchestrator session and member worker signals, and turns them into wakes, escalations and restarts.
  - `workstream.*` RPC methods are registered with the runtime.
- **Orchestration runtime** (`src/main/runtime/orchestration/`): each workstream owns exactly one orchestration Run. The orchestrator is that Run's structured coordinator. Worker start is unchanged, except for two additions: a per-workstream cap check, and member and branch hooks.
- **Public RPC gate** (`src/main/runtime/rpc/public-contract-gate.ts`): one new admission rule forces your approval for mutations that a workstream orchestrator makes against a non-member.
- **Renderer** (`src/renderer/src/components/fork-workstreams/`, plus edits in the sidebar, right sidebar, chat and dialogs): a Workstreams sidebar block, a `workstream` right-panel tab, synthesized activity rows in the orchestrator chat, New and Close dialogs, and an Archive page.
- **CLI** (`src/cli/fork-workstreams/`): `quirky workstream …`, the orchestrator's interface.
- **Mobile** (`mobile/src/fork-workstreams/`, Expo): the list section, plus reuse of the existing session screen.
- **Shared** (`src/shared/fork-workstreams/`): types, zod schemas, the capability constant, pure planners (roll-up, sidebar diversion, branch allocation, folder slug) and the orchestrator preamble.

Remote and mobile clients reach the record only through `workstream.*` RPCs, gated on the `workstreams.v1` capability. No existing record (WorktreeMeta, FolderWorkspace, PersistedState) gains a field. That keeps older clients ignorant of workstreams and showing members as ordinary workspaces ([logic: Key decisions](logic.md#key-decisions--rationale), SC-12).

## Code references

### Create

| Path                                                                                       | Holds                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/shared/fork-workstreams/workstream-types.ts`                                          | Record and sub-shapes (Data models)                                                                                                                                                                                                                          |
| `src/shared/fork-workstreams/workstream-schema.ts`                                         | zod schemas. Every enum uses `openEnum` from `src/shared/zod-salvage.ts`                                                                                                                                                                                     |
| `src/shared/fork-workstreams/capability.ts`                                                | `WORKSTREAMS_RUNTIME_CAPABILITY = 'workstreams.v1'`                                                                                                                                                                                                          |
| `src/shared/fork-workstreams/workstream-rollup.ts`                                         | Pure roll-up from member/session statuses to `{needsYou, working, done}`                                                                                                                                                                                     |
| `src/shared/fork-workstreams/workstream-sidebar-diversion.ts`                              | Pure `workspaceKey → workstreamId` map builder used to divert members out of repo groups                                                                                                                                                                     |
| `src/shared/fork-workstreams/workstream-branch-allocation.ts`                              | Pure allocator: shared branch for the first owned worktree per repo, `-2`, `-3`… after that                                                                                                                                                                  |
| `src/shared/fork-workstreams/workstream-slug.ts`                                           | Slug and folder-name derivation (safe-slug rules copied from `src/main/fork-loops/loop-notes-file.ts` `assertSafeSlug`)                                                                                                                                      |
| `src/shared/fork-workstreams/orchestrator-preamble.ts`                                     | Standing instructions for a fresh orchestrator and for a restart                                                                                                                                                                                             |
| `src/shared/fork-workstreams/workstream-rpc-contract.ts`                                   | Params and result schemas for every `workstream.*` method (RPC surface)                                                                                                                                                                                      |
| `src/shared/fork-workstreams/workstreams-bridge-contract.ts`                               | Preload bridge type                                                                                                                                                                                                                                          |
| `src/main/runtime/orchestration/workstream-worker-hooks.ts`                                | Hooks port and its no-op default                                                                                                                                                                                                                             |
| `src/preload/api/workstreams-bridge.ts`                                                    | Preload implementation                                                                                                                                                                                                                                       |
| `src/main/fork-workstreams/workstream-ipc-forward.ts`                                      | `workstreams:changed` push                                                                                                                                                                                                                                   |
| `src/main/fork-workstreams/workstream-store.ts`                                            | `WorkstreamStore`. Durable per-file writes using `writeDurableSecureJsonFile` (precedent `src/main/ledger/ledger-store-persistence.ts:96`)                                                                                                                   |
| `src/main/fork-workstreams/workstream-service.ts`                                          | `WorkstreamService`                                                                                                                                                                                                                                          |
| `src/main/fork-workstreams/workstream-folder.ts`                                           | Folder path resolution and the seeding of `brief.md`, `plan.md` and `log.md` through `IFilesystemProvider`                                                                                                                                                   |
| `src/main/fork-workstreams/workstream-supervisor.ts`                                       | `WorkstreamSupervisor`, covering orchestrator death/resume and worker signal wakes                                                                                                                                                                           |
| `src/main/fork-workstreams/workstream-close.ts`                                            | Close preview evidence and the close commit                                                                                                                                                                                                                  |
| `src/main/fork-workstreams/workstream-escalation.ts`                                       | Escalation ask creation and cross-surface settlement                                                                                                                                                                                                         |
| `src/main/fork-workstreams/registration.ts`                                                | Wiring at runtime startup (precedent `src/main/fork-loops/registration.ts`)                                                                                                                                                                                  |
| `src/main/runtime/rpc/methods/fork-workstreams/workstreams.ts`                             | `workstream.*` method definitions (precedent `src/main/runtime/rpc/methods/fork-loops/loops.ts`)                                                                                                                                                             |
| `src/main/runtime/orchestration/db/schema/migrate-v44.ts`                                  | `runs.workstream_id` column                                                                                                                                                                                                                                  |
| `src/cli/fork-workstreams/specs.ts`, `handlers.ts`                                         | `quirky workstream` commands (precedent `src/cli/fork-loops/`)                                                                                                                                                                                               |
| `src/renderer/src/fork-workstreams/workstreams-slice.ts`, `wire-workstreams-ipc-events.ts` | Store slice and hydration (precedent `src/renderer/src/fork-loops/loops-slice.ts`)                                                                                                                                                                           |
| `src/renderer/src/components/fork-workstreams/`                                            | `WorkstreamsSidebarSection.tsx`, `WorkstreamPanel.tsx`, `WorkstreamTodos.tsx`, `NewWorkstreamDialog.tsx`, `CloseWorkstreamDialog.tsx`, `WorkstreamArchivePage.tsx`, `WorkstreamBreadcrumb.tsx`, `WorkstreamActivityRow.tsx`, `locales/{en,es,ja,ko,zh}.json` |
| `mobile/src/fork-workstreams/`                                                             | `use-workstreams.ts`, `WorkstreamListSection.tsx`, `WorkstreamMemberStrip.tsx`                                                                                                                                                                               |

### Modify

| Path                                                                                                                                                                                                                                                                                                                                                                                         | Change                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/protocol-version.ts` (`RUNTIME_CAPABILITIES`, ~l.195)                                                                                                                                                                                                                                                                                                                            | Append `WORKSTREAMS_RUNTIME_CAPABILITY`. Do **not** bump `RUNTIME_PROTOCOL_VERSION`                                                                                                                  |
| `src/shared/protocol-version-published-capabilities.test.ts`                                                                                                                                                                                                                                                                                                                                 | Add the capability to the frozen baseline                                                                                                                                                            |
| `src/main/runtime/rpc/methods/index.ts` (~l.67, ~l.89)                                                                                                                                                                                                                                                                                                                                       | Register the workstream methods                                                                                                                                                                      |
| `src/main/runtime/orchestration/db/schema/migrate.ts`, `src/main/runtime/orchestration/db/contract-constants.ts` (`SCHEMA_VERSION = 43` → 44), `src/main/runtime/orchestration/db/schema/schema-column-probes.ts` (add a `runs.workstream_id` probe if the file probes `runs` columns), `src/main/runtime/orchestration/db/runs/run-create.ts` (`createRun` accepts optional `workstreamId`) | Wire `migrate-v44` after v43                                                                                                                                                                         |
| `src/main/runtime/orchestration/types.ts` `RunRow` (l.44)                                                                                                                                                                                                                                                                                                                                    | Add `workstream_id: string \| null`                                                                                                                                                                  |
| `src/main/runtime/rpc/methods/orchestration/worker/workers.ts` (~l.38-45)                                                                                                                                                                                                                                                                                                                    | Once the Run is resolved and before either branch: the cap check, then the branch override and member registration when the Run has a `workstream_id`                                                |
| `src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-start.ts` (near the `resolveChildDispatchDepth` call, l.155)                                                                                                                                                                                                                                                              | Transactional cap guard: `assertWorkstreamWorkerCapacity`                                                                                                                                            |
| `src/main/runtime/rpc/methods/orchestration/worker/worker-worktree-creation.ts` (`createWorkerWorktree` params, l.16-34) and `src/main/runtime/rpc/methods/orchestration/federation/federated-worker-agent-launch.ts` (`createManagedWorktree` call, ~l.79)                                                                                                                                  | Accept an optional `branch` and pass it as `branchNameOverride` to `runtime.createManagedWorktree` (already supported by `src/main/runtime/runtime-managed-worktree-create-types.ts`)                |
| `src/main/runtime/orchestration/db/dispatch-depth.ts`                                                                                                                                                                                                                                                                                                                                        | Home of `countLiveWorkstreamDispatches(db, workstreamId)` beside `resolveChildDispatchDepth`                                                                                                         |
| `src/main/runtime/rpc/public-contract-gate.ts` `admitPublicCall` (l.222-269) and `gatePublicContract` (l.210)                                                                                                                                                                                                                                                                                | Workstream boundary rule (Contracts §Boundary)                                                                                                                                                       |
| `src/main/runtime/approvals/approval-gate.ts`                                                                                                                                                                                                                                                                                                                                                | `require` accepts an optional reason line for the card                                                                                                                                               |
| `src/main/runtime/rpc/public-call-resolvers.ts` `resolveTargetWorktreeId` (l.72)                                                                                                                                                                                                                                                                                                             | Reused unchanged by the boundary rule. Widen only if a mutating method lacks a resolver (see Ask)                                                                                                    |
| `src/main/runtime/orchestration/mailbox-notification-coordinator.ts`                                                                                                                                                                                                                                                                                                                         | Accept the new message type `workstream_signal`                                                                                                                                                      |
| `src/main/runtime/orchestration/types.ts` `MESSAGE_TYPES` (l.3)                                                                                                                                                                                                                                                                                                                              | Append `'workstream_signal'`                                                                                                                                                                         |
| `src/main/runtime/orchestration/mailbox-pointer-eligibility.ts`                                                                                                                                                                                                                                                                                                                              | Treat `workstream_signal` as pointer-eligible                                                                                                                                                        |
| `src/main/runtime/workspace-notification-mute.ts` (l.36) and `quirky-runtime-agent-transitions.ts` (l.34 `isWorkspaceMuted`)                                                                                                                                                                                                                                                                 | Mute members of an active workstream                                                                                                                                                                 |
| `src/shared/notification-settings-types.ts`                                                                                                                                                                                                                                                                                                                                                  | Add the notification source `workstream-milestone`                                                                                                                                                   |
| `src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts`                                                                                                                                                                                                                                                                                                                          | Route the mobile-facing `workstream.*` methods to `EXECUTION_HOST_METHODS`                                                                                                                           |
| `src/shared/sidebar-list/sidebar-row-plan.ts` `planSidebarRows` inputs (l.58)                                                                                                                                                                                                                                                                                                                | New optional input `divertedWorkspaceKeys: ReadonlySet<string>`. Matching rows are skipped before repo bucketing (precedent `src/shared/fork-worktree-groups/worktree-loose-group-membership.ts:34`) |
| `src/renderer/src/components/sidebar/index.tsx` (~l.174-193)                                                                                                                                                                                                                                                                                                                                 | Mount `WorkstreamsSidebarSection` between `SidebarHeader` and `WorktreeList`                                                                                                                         |
| `src/renderer/src/components/sidebar/worktree-list/listing/use-section-rows.ts`                                                                                                                                                                                                                                                                                                              | Pass `divertedWorkspaceKeys`                                                                                                                                                                         |
| `src/shared/ui-chrome-types.ts` `RightSidebarTab` (l.94), `TopLevelView` (l.123)                                                                                                                                                                                                                                                                                                             | Add `'workstream'` and `'workstreams-archive'`                                                                                                                                                       |
| `src/renderer/src/components/right-sidebar/use-right-sidebar-activity-items.ts`, `right-sidebar-panel-content.tsx`, `right-sidebar-effective-tab.ts`                                                                                                                                                                                                                                         | Register the tab (precedent `fork-ask-question-tool/ask-activity-item.ts`)                                                                                                                           |
| `src/renderer/src/store/right-sidebar-route.ts`, `src/shared/rpc-contract/client-ui-params.ts`, `src/main/persistence/applying-settings/ui-selection-normalization.ts`                                                                                                                                                                                                                       | Accept the new tab and view ids                                                                                                                                                                      |
| `src/renderer/src/app-shell/AppWorkspaceShell.tsx` (`ActivePage`, ~l.70-100)                                                                                                                                                                                                                                                                                                                 | Route `workstreams-archive`                                                                                                                                                                          |
| `src/renderer/src/store/slices/ui/ui-slice-contract-contextual.ts` (`activeModal`, ~l.33-58) and `src/renderer/src/app-shell/AppRootSurfaces.tsx`                                                                                                                                                                                                                                            | Add the modals `new-workstream` and `close-workstream`                                                                                                                                               |
| `src/renderer/src/components/chat/chat-turns.ts` (`ChatBlock`, l.24) and `chat/turn/Turn.tsx` (render switch ~l.95, `blockKey` ~l.146, `rowKindOf` ~l.176)                                                                                                                                                                                                                                   | Add the synthesized block `workstream-activity`                                                                                                                                                      |
| `src/renderer/src/components/chat/session/ChatSession.tsx` (notices ~l.180-190)                                                                                                                                                                                                                                                                                                              | Restarting notice, using `src/renderer/src/components/native-chat/NativeChatComposerNotices.tsx`                                                                                                     |
| `src/renderer/src/app-shell/TitlebarMainStrip.tsx` (l.35)                                                                                                                                                                                                                                                                                                                                    | Mount `WorkstreamBreadcrumb` when the focused workspace is a member                                                                                                                                  |
| `src/renderer/src/i18n/fork-localization-catalogs.ts`                                                                                                                                                                                                                                                                                                                                        | Register the `fork-workstreams` locales                                                                                                                                                              |
| `mobile/src/host-screen/host-workspace-list.tsx`, `mobile/src/worktree/workspace-list-sections.ts`                                                                                                                                                                                                                                                                                           | Add the Workstreams section and member diversion                                                                                                                                                     |
| `src/main/runtime/mobile-rpc-allowlist.test.ts`                                                                                                                                                                                                                                                                                                                                              | Picks up mobile `sendRequest('workstream.*')` calls automatically                                                                                                                                    |

## Contracts & interfaces

### WorkstreamService (main, owning host) ([logic: Data flow](logic.md#data-flow))

CONTRACT:

```
create(input: {name?: string; tracker?: TrackerRef; orchestratorAgent: AgentId; orchestratorModel?: string}) -> Workstream
  errors: workstream_name_required | tracker_already_linked {workstreamId} | tracker_not_found
attachMember(id, member: {hostId: string; workspaceKey: WorkspaceKey}) -> Workstream
  errors: workspace_in_other_workstream {workstreamId} | workstream_archived
detachMember(id, member) -> Workstream
allocateBranch(id, repoKey: {hostId, repoId}) -> {branch: string; suffix: number | null}
addTodo(id, {text, by: 'user' | 'orchestrator'}) / updateTodo(id, todoId, patch) / reorderTodos(id, ids[]) -> Workstream
appendActivity(id, entry: ActivityEntry) -> void
closePreview(id) -> ClosePreview
closeCommit(id, {removeWorkspaceKeys: string[]}) -> Workstream
reopen(id) -> Workstream
updateSettings(id, {workerCap?: number; defaultWorkerAgent?: AgentId}) -> Workstream
```

- **Owning host.** Only the host that created the workstream mutates it. A call reaching another host returns `not_owner`.
- **Seeding.** `create` writes the folder and seeds `brief.md` from the tracker item (title, description, acceptance criteria) when one is given. `plan.md` and `log.md` start as short headers. It then creates a FolderWorkspace for the folder, records it as `home`, creates the orchestration Run with `workstream_id`, and launches the orchestrator through `agent.launch` (target `existing` folder workspace, `surface: 'chat'`, prompt = `orchestrator-preamble` + brief). The record is persisted **before** the launch. A failed launch leaves the record with `orchestrator.state = 'stopped'` and an activity entry; no orphan is left behind.
- **Exclusivity.** `attachMember` and auto-registration refuse a `{hostId, workspaceKey}` already in another non-archived workstream.
- **Branch allocation.** `allocateBranch` is deterministic. The first owned worktree in a `{hostId-independent repo identity}` gets `<branchPrefix>/<slug>`, and each later one gets `-2`, `-3`… in allocation order. Repo identity is the repo's remote URL when one exists, otherwise `repoId`. This lets the `-N` rule span hosts (amendment 2026-12-01).
- **Todo wakes.** A user todo edit appends activity and enqueues a `workstream_signal {kind: 'todo-changed'}` mailbox message to the Run's coordinator (Wake contract). An orchestrator edit wakes nobody.
- **Closing.**
  - `closeCommit` removes only owned members listed in `removeWorkspaceKeys`, via the existing `worktree.rm` path with `force` (SC-9 and SC-11 accept data loss on checked rows).
  - It detaches every other member, stops the orchestrator session, and releases the Run's live workers in the removed worktrees.
  - It sets `archivedAt`. The folder and the record file stay.
  - `removeWorkspaceKeys` containing an attached member → `cannot_remove_attached`.

### Worker start hooks ([logic: SC-2, SC-3, SC-13](logic.md#behavior--scenarios))

In `workers.ts`, once the Run is resolved:

1. **Cap.** If `run.workstream_id` is set and `countLiveWorkstreamDispatches ≥ workerCap`, the call fails with `workstream_worker_cap {cap, live}` before any worktree, terminal or row is created. The same check runs again inside the dispatch-creation transaction (`assertWorkstreamWorkerCapacity`), because a handler-only check races concurrent starts.
   - **Live** means a `worker_dispatches` row in a non-terminal status. Remote (federated) starts count by their home-side `federated_dispatches` rows. Released, failed and abandoned dispatches don't count.
2. **Branch.** When the start creates a new worktree (`new-top-level` / `new-child`, local or `--on`), the handler asks the hooks port (`allocateBranch`) for the branch unless the caller passed an explicit one. It passes the branch down as `branch` to `createWorkerWorktree` (local) or `launchFederatedWorkerAgent` (remote), which forward it as `branchNameOverride` to `runtime.createManagedWorktree`.
3. **Membership.** On success, the new worktree is registered as an `owned` member with its `hostId`. A start into an existing worktree that is not a member is a **boundary** case (below), not an auto-attach.

### Boundary rule ([logic: SC-6](logic.md#behavior--scenarios))

Two layers, per the 2026-12-01 amendment.

- **Who is an orchestrator.** A caller counts as one when the **verified** `OrchestrationSessionCaller` (`orchestration-caller-identity.ts:20`) is the coordinator session of a Run with `workstream_id`. The self-declared `CallerHint` is never trusted for this.
- **What is gated.** For such a caller, any method that is a mutation (a public `mutate` spec or `legacyDestructive`) and whose `resolveTargetWorktreeId` resolves to a workspace that is neither a member nor the workstream's home calls `ApprovalGate.require` (`src/main/runtime/approvals/approval-gate.ts:67`). It uses the method's own destructive category when it has one, else `file-overwrite-delete`, with a reason line naming the workstream boundary. **No `ApprovalCategory` is added** (`agentApprovalPolicy` is a `Record<ApprovalCategory, …>` and a new member would change settings). The forced path skips `policyFor`, and `gatePublicContract`'s early return for calls that aren't opted in (`public-contract-gate.ts:213-218`) is bypassed when the caller is a workstream orchestrator. "Quirky file writes" in SC-6 are simply the `files.*` mutations, which this generic rule covers.
- **What is not gated.** Reads are never gated. Member targets are never gated by this rule; they still pass the normal policy for their category.
- **Where the card appears.** The approval card renders in the orchestrator's chat pane. The pane key is derived from the orchestrator's structured session (`structuredAgentSessionPaneKey`), not from `QUIRKY_TERMINAL_HANDLE`.
- **Agent-side limit.** The orchestrator is launched with its agent's own permission configuration limiting direct file writes to the workstream folder: Claude Code's default permission mode scoped to the folder, or Codex's `workspace-write` sandbox rooted at the folder. Writes outside the folder then surface as that agent's normal permission request in the orchestrator chat.

### Wake contract ([logic: Data flow → Waiting](logic.md#data-flow))

Wakes reuse the existing mailbox pointer delivery (`mailbox-notification-coordinator.ts`, `structured-mailbox-pointer-delivery.ts`). Existing `worker_done`, `question` and `escalation` already wake the coordinator. `WorkstreamSupervisor` adds `workstream_signal` messages for:

| Kind                 | Source                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `worker-needs-input` | A member worker's `observation.agentWait` (`worker/worker-observation.ts`) or `turn.needs-input` public event becoming true |
| `worker-stopped`     | A member worker exits without `worker_done` (only when no escalation was already raised by `lifecycle-reconciliation.ts`)   |
| `todo-changed`       | A user todo edit                                                                                                            |
| `escalation-settled` | The user answered an escalation anywhere                                                                                    |
| `member-changed`     | You attached or detached a member                                                                                           |

Payloads carry ids and a one-line summary, never transcripts. Signals are de-duplicated per `(kind, subject)` while an earlier one is unacknowledged.

### Escalation contract ([logic: SC-4](logic.md#behavior--scenarios))

CONTRACT:

```
workstream.escalate({workstreamId, workerSessionId, requestId?, question, options: {id, label, description?}[]}) -> {escalationId}
workstream.escalationAnswer({escalationId, optionId? , text?}) -> void   // from desktop or mobile
```

- `escalate` registers an ask in the existing ask registry (`src/main/fork-ask-question-tool/ask-registry.ts`), anchored to the orchestrator's chat pane. It marks the worker `needsYou`, and fires a `pending-ask` notification.
- An answer (via `ask.answer` or `escalationAnswer`) resolves the ask, records activity, and wakes the orchestrator with `escalation-settled` including the answer. The orchestrator relays it to the worker; Quirky does not write to the worker itself.
- If the worker's own pending request (`requestId`) is resolved directly (you answered in the worker), the supervisor cancels the ask and wakes with `escalation-settled {by: 'worker'}`.
- Postcondition: no escalation outlives its worker request or its worker session.

### Orchestrator supervision ([logic: SC-7](logic.md#behavior--scenarios))

- `WorkstreamSupervisor` treats the orchestrator as dead when its lease reports `deathEvidence` (`src/shared/agent-session-record.ts:140`) and no shutdown is in progress.
- On death, it first tries a resume of the same provider conversation (`createSession(…, {resumeFrom: {providerSessionId}})`, as `quirky chat resume` does at `src/cli/handlers/chat.ts:303`).
  - If that fails or is refused, it launches a fresh orchestrator in the home folder with the restart preamble.
  - Either way, it re-binds the Run's coordinator to the new session (`unbindOtherRunsForCoordinator` semantics in `db/runs/run-create.ts:9`), updates `orchestrator` in the record, and appends activity.
- At most 3 automatic restarts per 10 minutes. After that, `orchestrator.state = 'stopped'`, and the home shows a notice with a Restart action.
- The app-quit/update resume path (`src/main/runtime/rpc/methods/structured-agent-session-restart-resume.ts`) is unchanged. On app start, the supervisor runs the same death check for every active workstream.

### Close preview evidence ([logic: SC-9](logic.md#behavior--scenarios))

Per member, `closePreview` returns: `ownership`, `dirtyFileCount` (`delete-worktree-dirty-change-counts.ts:71` logic), `unpushedCommitCount` (`readWorkspaceCleanupGitEvidence`, `src/main/ipc/workspace-cleanup-git-evidence.ts:36`), `review` (`hostedReview.forBranch` state), `exists`, and `preselectRemove`. `preselectRemove` is true only when the member is owned, has 0 dirty files, has 0 unpushed commits, and its review is `merged`. Evidence that can't be read (host offline) yields `unknown` and `preselectRemove: false`.

### Errors common to every WorkstreamService method

`workstream_not_found` (unknown id); `not_owner` (called on a host that doesn't own it); `workstream_archived` (any mutation except `reopen`, `closePreview` and reads on an archived workstream); `todo_not_found`; `todo_ids_mismatch` (reorder ids aren't exactly the current set); `workstream_not_archived` (reopen of an active one); `worker_not_member` (escalate/attach-file naming a session outside the members); `invalid_worker_cap` (outside 1..16). Every error is a `PublicRpcError` code; the record is unchanged when any is raised.

Branch allocation detail: `repoIdentity` is the `origin` remote URL normalized (lowercase host, credentials stripped, trailing `.git` removed). With no remote it is `repo:<repoId>@<hostId>`, so `-N` suffixes are shared across hosts only for repos with a remote.

### RPC surface (`src/shared/fork-workstreams/workstream-rpc-contract.ts`)

CONTRACT:

```
workstream.list({archived?: boolean; query?: string}) -> {workstreams: WorkstreamSummary[]}      // read; mobile
workstream.get({id}) -> {workstream: Workstream; liveWorkerCount: number}                                                   // read; mobile
workstream.readDoc({id, doc: 'brief'|'plan'|'log'}) -> {text: string}                             // read; mobile
workstream.create(CreateInput) -> {workstream}
workstream.updateSettings({id, workerCap?, defaultWorkerAgent?}) -> {workstream}
workstream.attachMember({id, hostId, workspaceKey}) / workstream.detachMember(...) -> {workstream}
workstream.todoAdd({id, text}) / todoUpdate({id, todoId, text?, state?, ownerSessionId?}) / todoReorder({id, todoIds}) -> {workstream}
workstream.log({id, text}) -> void                 // appends to log.md and activity
workstream.milestone({id, text}) -> void           // notification source 'workstream-milestone'
workstream.escalate(...) / workstream.escalationAnswer(...)    // Escalation contract below
workstream.attachFile({id, workerSessionId, path}) -> {destinationPath: string}
workstream.closePreview({id}) -> ClosePreview      // destructive previewer for closeCommit
workstream.closeCommit({id, removeWorkspaceKeys}) -> {workstream}   // destructive: workspace-delete
workstream.reopen({id}) -> {workstream}
```

- `WorkstreamSummary` = `{id, name, tracker, archivedAt, rollup: {needsYou, working, done}, home, orchestrator: {agentSessionId, state}, liveWorkerCount}`. `liveWorkerCount` is computed server-side from the Run's live dispatches (`countLiveWorkstreamDispatches`).
- `list` with `archived: true` returns archived ones only. `query` matches, case-insensitively, the name, the tracker key and title, and the text of `brief.md`, `plan.md` and `log.md`. This is the archive search.
- Mobile opens the orchestrator through `home.workspaceKey` and `orchestrator.agentSessionId`, using the existing session screen.
- The orchestrator-facing calls (`todo*`, `log`, `milestone`, `escalate`, `attachFile`) resolve `id` from the verified caller session when it is omitted.
- **Renderer push.** After every record mutation the service emits `workstreams:changed {id}` to the window (precedent `src/main/fork-loops/loop-ipc-forward.ts`) and calls `notifyReposChangedForRemoteClients` so paired clients refetch. It never adds a new `RuntimeClientEvent` type. The preload bridge contract is pinned in `src/shared/fork-workstreams/workstreams-bridge-contract.ts`: `{list, get, readDoc, create, updateSettings, attachMember, detachMember, todoAdd, todoUpdate, todoReorder, closePreview, closeCommit, reopen, escalationAnswer, onChanged(cb) -> unsubscribe}`, each taking and returning the RPC shapes above. It is implemented in `src/preload/api/workstreams-bridge.ts` (Create) and exposed beside `folder-workspaces-bridge.ts`.

### Hooks port (`src/main/runtime/orchestration/workstream-worker-hooks.ts`)

The orchestration runtime and the public gate never import `fork-workstreams`. They call this port, which `src/main/fork-workstreams/registration.ts` installs at startup. The default is a no-op port: no workstream for any Run, and boundary checks pass.

CONTRACT:

```
interface WorkstreamWorkerHooks {
  workstreamForRun(runId: string): {workstreamId: string; workerCap: number} | null
  workstreamForOrchestratorSession(agentSessionId: string): {workstreamId: string} | null
  allocateBranch(workstreamId: string, repo: {hostId: string; repoId: string}): Promise<string>
  registerOwnedMember(workstreamId: string, member: {hostId: string; workspaceKey: WorkspaceKey; branch: string | null}): Promise<void>
  isMemberOrHome(workstreamId: string, target: {hostId: string; worktreeId: string}): boolean
}
setWorkstreamWorkerHooks(hooks: WorkstreamWorkerHooks): void
getWorkstreamWorkerHooks(): WorkstreamWorkerHooks
```

### Attached files ([logic: Data flow → Delegating](logic.md#data-flow))

- `attachFile` reads `path`, which must be inside the workstream folder (else `attachment_outside_workstream`), on the owning host. It copies the file once to the worker's workspace on the worker's host at `<workspace root>/.quirky/workstream/<basename>`, adding `/.quirky/workstream/` to that checkout's `info/exclude` the way `ensureLoopNotesFile` does (`src/main/fork-loops/loop-notes-file.ts:5,115`).
- Local and SSH targets are written through `IFilesystemProvider.writeFileBase64` (`src/main/providers/filesystem-provider-contract.ts:90`). Paired runtime hosts use the chunked pump in `src/main/ipc/agent-session-attachment-upload.ts`.
- The limit is 10 MB per file (`attachment_too_large`). A missing source gives `attachment_source_missing`. An existing destination is overwritten.
- It returns the destination path, which the orchestrator puts in the worker's brief.

### Reopen ([logic: SC-10](logic.md#behavior--scenarios))

`reopen` clears `archivedAt` and re-checks every member recorded at close. A member whose workspace still exists on its host (`runtime.showManagedWorktree`, or the folder-workspace list) rejoins with its original ownership. A missing member is dropped, with a `member-detached` activity entry. Reopen then creates a new Run, launches a fresh orchestrator with the restart preamble, and appends `reopened`.

### Worker-stopped source

`WorkstreamSupervisor` subscribes to worker lifecycle through the escalations that `src/main/runtime/orchestration/lifecycle-reconciliation.ts` already raises for exits without `worker_done`. It emits `worker-stopped` only when no such escalation reached the coordinator within 5 s of the exit.

### CLI (orchestrator-facing)

COMMAND:

```
quirky workstream show [--json]                     # the caller's workstream (resolved from the verified session)
quirky workstream todo add|update|done|reorder ...
quirky workstream log "<decision>"                  # appends to log.md and to activity
quirky workstream escalate --worker <session> [--request <id>] --question <q> --option <id>=<label> ...
quirky workstream milestone "<text>"                # milestone notification
quirky workstream attach-file --worker <session> <path>...
```

Worker launch stays `quirky orchestration worker-start` (the branch, cap and membership hooks are automatic). Pushes and draft PRs use `git.push` and `hostedReview.create {draft: true}` via the existing paths. Merging is never exposed.

## Data models

([logic: Key decisions](logic.md#key-decisions--rationale): todos in the record; SC-9 close evidence; SC-12 membership only in the record)

SCHEMA (`src/shared/fork-workstreams/workstream-types.ts`):

```
Workstream {
  id: string                       // 'ws_' + ulid
  schemaVersion: 1
  name: string
  slug: string
  ownerHostId: string
  createdAt, updatedAt: ISO string
  archivedAt: ISO string | null
  tracker: TrackerRef | null       // {provider: openEnum('jira','linear','github','gitlab','quirky'), key: string, url: string, title: string}  // url is '' for a Quirky issue, which is resolved in the creating host's issue store
  branchBase: string               // e.g. 'you/acme-412-checkout-tax'
  settings: {workerCap: number /*default 4, 1..16*/; defaultWorkerAgent: string | null}
  home: {hostId: string; workspaceKey: WorkspaceKey; folderPath: string}
  orchestrator: {agent: string; model: string | null; agentSessionId: string | null; providerSessionId: string | null;
                 state: openEnum('starting','running','restarting','stopped'); restarts: ISO string[]}
  runId: string
  members: Member[]
  todos: Todo[]
  activity: ActivityEntry[]        // newest last; capped at 500, oldest dropped
}
Member { hostId: string; workspaceKey: WorkspaceKey; ownership: openEnum('owned','attached'); repoIdentity: string | null;
         branch: string | null; addedAt: ISO string; addedBy: openEnum('user','orchestrator') }
Todo { id: string; text: string; state: openEnum('open','in-progress','done'); ownerSessionId: string | null;
       createdBy: openEnum('user','orchestrator'); createdAt, updatedAt: ISO string }
ActivityEntry { at: ISO string; kind: openEnum('worktree-created','worker-started','worker-done','todo-changed','pr-opened',
                'worktree-removed','member-attached','member-detached','orchestrator-restarted','escalated','escalation-settled',
                'milestone','closed','reopened'); summary: string; subject: string | null }
ClosePreview { members: {member: Member; exists: boolean; dirtyFileCount: number | 'unknown';
               unpushedCommitCount: number | 'unknown'; review: openEnum('none','open','draft','merged','closed','unknown');
               preselectRemove: boolean}[] }
```

- _Waiting on you_ on a todo is derived, not stored: its `ownerSessionId` has an open escalation.
- The roll-up is derived from member session statuses: `needs-you` per `hookRowAgentPhase` (`src/shared/agent-transitions.ts:26`), plus any open escalation.

Storage: `<profile dir>/workstreams/<id>.json` (the directory resolved like `ledgerDirectoryForStore`, `src/main/ledger/ledger-service.ts:277`). A malformed file is quarantined to `<id>.json.corrupt-<ts>` and skipped; it never blocks the others.

Folder: `<dirname(settings.workspaceDir)>/workstreams/<slug>/`, which is `~/quirky/workstreams/<slug>` by default. The path is derived from the setting, never hard-coded, so `QUIRKY_USER_DATA`-isolated tests stay isolated. A slug collision appends `-2`, `-3`.

## DO-NOT-CHANGE fences

([logic: Scope & non-goals](logic.md#scope--non-goals), SC-12)

- **`RUNTIME_PROTOCOL_VERSION`** (`src/shared/protocol-version.ts`). Capability-gating is how mixed versions stay compatible. A bump forces every paired client to upgrade.
- **`WorktreeMeta`, `FolderWorkspace` and `PersistedState` shapes.** Older builds rebuild these field by field and drop unknown fields, and stamping membership there would break SC-12's quiet degradation. Membership lives only in the workstream record.
- **`buildDispatchPreamble` worker text** (`src/main/runtime/orchestration/preamble.ts`). Non-workstream orchestration runs depend on it. Workstream additions go in the brief, not in the preamble.
- **`agentApprovalPolicy` defaults** (`src/shared/default-global-settings.ts:287`). Existing users' approval behavior must not change. The boundary rule adds a forced path instead.
- **`resolveChildDispatchDepth` semantics** (`db/dispatch-depth.ts:208`). The nesting cap is a separate invariant. The workstream cap sits beside it and never replaces it.
- **The app-restart resume flow** (`src/main/runtime/rpc/methods/structured-agent-session-restart-resume.ts`, its implementation under `src/main/native-chat/agent-session-wire/`, and `src/renderer/src/components/NativeChatResumeOnRestartModal.tsx`). Its user-facing behavior and its `nativeChatResumeWorkOnRestart` default are shipped. The supervisor adds mid-run recovery only for workstream orchestrators.

## Always / Ask / Never

**Always**

- Gate every new RPC and UI entry point on `workstreams.v1`. Treat `method_not_found` and `forbidden` from a host as "no workstreams".
- Use `openEnum` for every enum in records and results that crosses the wire. Request-param enums stay closed, so the server rejects unknown input.
- Key members by `{hostId, workspaceKey}`.
- Identify the orchestrator by the verified session caller.
- Write the record before side effects, and record an activity entry for every structural action.
- Keep both sidebar feeds working: the renderer-published catalog and the `QUIRKY_SIDEBAR_INPUTS=main` path (`src/main/runtime/sidebar-inputs/`). Put diversion in shared `planSidebarRows` inputs so both get it.
- Route UI strings through `translate()` with the `fork-workstreams` catalog. Use Quirky tokens and shadcn primitives per `docs/STYLEGUIDE.md`.

**Ask** (implementer stops and reports `NEEDS_CONTEXT`)

- A mutating method the boundary rule must cover has no `resolveTargetWorktreeId` resolver.
- An agent's CLI offers no way to scope direct writes to a folder at launch.
- `createSession(resumeFrom)` changes the Quirky session id in a way the Run binding can't follow.
- The mobile session screen can't open a structured orchestrator session from a host workspace list.

**Never**

- Merge a PR, or mark one ready, from any workstream path.
- Trust `QUIRKY_CALLER_ROLE` or another self-declared hint for authorization.
- Add Windows or Linux branches.
- Run `pnpm typecheck` or the full test suite locally.
- Write membership into WorktreeMeta or FolderWorkspace.

## Cross-cutting

([logic: Key decisions](logic.md#key-decisions--rationale))

- **Security.** The boundary rule is server-side and keyed on the verified caller. Workstream RPCs that mutate (create, close, reopen, attach, settings) are classified `mutate`. `closeCommit` is destructive under `workspace-delete`, with a previewer that returns `ClosePreview`. The escalation answer is treated like `ask.answer`.
- **Mixed versions.**
  - New mailbox message type: `MESSAGE_TYPES` is a closed list in the orchestration DB, and the DB is host-local. A remote worker never reads `workstream_signal`, because signals go only to the home-side coordinator.
  - New `RightSidebarTab` and `TopLevelView` ids pass through `ui-selection-normalization.ts`, so an older build that persisted settings drops them back to defaults.
- **Observability.** Every structural action produces an `ActivityEntry`. Supervisor restarts log at info level with the workstream id. Cap refusals log at info level.
- **Migration.** Only `migrate-v44` (additive nullable column). The record store is new.
- **Rollback.** Removing the feature leaves inert JSON files and a nullable column. Older builds ignore both.

## Testing strategy

([logic: Behavior & scenarios](logic.md#behavior--scenarios), [Screens](logic.md#screens))

Run one file at a time (`QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`). Avoid the low-value tests listed in `docs/reference/test-antipatterns.md`.

| Test file                                                                                                                                    | Must cover                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/workstream-branch-allocation.test.ts`                                                                           | First, second and third allocation per repo identity, across hosts. Determinism. Explicit branch passes through                                                  |
| `src/shared/fork-workstreams/workstream-rollup.test.ts`                                                                                      | needs-you from blocked/waiting and from open escalations. Done. Empty                                                                                            |
| `src/shared/fork-workstreams/workstream-sidebar-diversion.test.ts`                                                                           | Archived workstreams don't divert. Exclusivity                                                                                                                   |
| `src/shared/sidebar-list/sidebar-row-plan.test.ts` (extend)                                                                                  | `divertedWorkspaceKeys` removes rows before repo bucketing. Absent input changes nothing                                                                         |
| `src/main/fork-workstreams/workstream-store.test.ts`                                                                                         | Round-trip, quarantine of a corrupt file, unknown-field tolerance                                                                                                |
| `src/main/fork-workstreams/workstream-service.test.ts`                                                                                       | Create (record before launch; launch failure state), exclusivity, todo wake, close commit (owned removed, attached detached, archived), reopen                   |
| `src/main/fork-workstreams/workstream-close.test.ts`                                                                                         | `preselectRemove` rules, including `unknown` evidence                                                                                                            |
| `src/main/fork-workstreams/workstream-supervisor.test.ts`                                                                                    | Resume, then fresh restart, restart budget, signal de-dup, escalation settled by worker                                                                          |
| `src/main/runtime/rpc/methods/orchestration/worker/workstream-worker-cap.test.ts`                                                            | Refusal at cap with no side effects. Concurrent starts can't exceed the cap. Remote counts. Released doesn't count                                               |
| `src/main/runtime/rpc/public-contract-gate.test.ts` (extend)                                                                                 | Orchestrator → non-member mutation forces approval under policy `agent`. Member target is not forced. A self-declared hint can't trigger or evade it. Reads pass |
| `src/main/runtime/orchestration/db/…/migrate-v44.test.ts`                                                                                    | Additive column, existing rows null                                                                                                                              |
| `src/shared/protocol-version-published-capabilities.test.ts` (extend)                                                                        | Capability present                                                                                                                                               |
| `src/main/runtime/mobile-rpc-allowlist.test.ts`, `runtime-rpc-mobile-method-routing.test.ts`                                                 | Pass with the new mobile calls                                                                                                                                   |
| Renderer: `WorkstreamsSidebarSection.test.tsx`, `WorkstreamPanel.test.tsx`, `CloseWorkstreamDialog.test.tsx`, `NewWorkstreamDialog.test.tsx` | Each logic-spec Screens state renders its distinguishing elements (happy-dom pattern from `src/renderer/src/components/sidebar/SidebarNav.test.tsx`)             |

The acceptance bar is that every SC in the logic spec has at least one test asserting its Then, plus the Screens acceptance items checked against the mock via a CDP screenshot of a hidden renderer (per AGENTS.md, never a visible window).

## Non-goals

- A new transport or protocol version.
- A per-session notification mute outside workstreams.
- GitHub/GitLab bare-key ticket lookup (the dialog's existing repo-scoped pickers handle those).
- Mobile create/close/doc editing (logic non-goal).
- Syncing the folder to other hosts.
- Changing how non-workstream orchestration runs behave.

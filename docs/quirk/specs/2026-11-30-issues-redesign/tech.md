# Issues: tech spec

**Status:** Authored and reviewed 2026-11-30. Logic spec: [logic.md](logic.md), Approved.

**Scope of this run:** delivery steps 1–3 (model, store, conversion, CLI, desktop UI, workflow), plus removal of the old ledger _renderer UI_ (see the logic spec's Amendments). Out of scope: step 4 (mobile) and step 5's removal of the old ledger store code and RPC methods.

## Architecture

Back-links: [Conceptual model](logic.md#conceptual-model), [Data flow](logic.md#data-flow).

Issues is a new main-process subsystem that sits beside `src/main/ledger/`.

**Store**

- One SQLite database per profile, at `<profile storage dir>/issues/issues.db`.
- It is opened with the `node:sqlite` wrapper and the versioned-migration pattern Heimdall uses: `ScopedSqliteDatabase` in `src/main/fork-heimdall/scoped-sqlite-database.ts:30`, over `src/main/sqlite/sync-database.ts`.
- If the file's `user_version` is newer than this build knows, the class opens it read-only, which keeps downgrades safe.
- Rows carry an immutable internal `uid`. Every row also has a **project key**, so one file serves every project.

**Service**

- `IssuesService` owns all reads and writes, plus duplicate matching, claim, triage and stale computation, undo, settings, labels, saved views, decisions and ledger conversion.
- It never imports Electron, because the runtime graph forbids it (`config/scripts/check-runtime-electron-ratchet.mjs`).

**Runtime wiring**

- A new mixin, `QuirkyRuntimeWithIssues` in `src/main/runtime/quirky-runtime-issues.ts`, sits directly above `QuirkyRuntimeWithLedger` in the mixin chain, wired the same way as `quirky-runtime-ledger.ts:33`.
- After every committed mutation it publishes the change twice:
  - `RuntimeClientEvent` `{ type: 'issuesChanged', projectKeys, revision }` through `this.emitClientEvent`, for paired and remote clients.
  - The notifier hook `issuesChanged` (`src/main/runtime/runtime-notifier-contract.ts`), for local windows.

**RPC**

- The `issues.*` methods live in `src/main/runtime/rpc/methods/issues.ts`, spread into `ALL_RPC_METHODS` in `methods/index.ts`.
- Capability `issues.v1` goes in `RUNTIME_CAPABILITIES` (`src/shared/protocol-version.ts`).
- The methods are classified by a namespace prefix and get no public method specs.

**CLI**

- The `quirky issue …` command group is hand-written, like `quirky ledger`. Hand-writing gives current-workspace targeting, a capability preflight, issue-specific output, and the orchestration evidence envelope. The generated CLI path does none of these.

**Old-command translation**

- `ledger.request` and `ledger.ui` stay registered with unchanged schemas.
- On a host with a working Issues service, their handlers send supported operations to `IssuesService` through `src/main/issues/ledger-translation.ts`.
- The `quirky ledger` CLI handlers don't change. They keep calling `ledger.request`, so they work against new hosts (translated) and old hosts (native).

**Renderer**

- Calls `issues.*` with `callRuntimeRpc(target, method, params)` (`src/renderer/src/runtime/runtime-rpc-client.ts:29`), which already handles local and paired runtimes. No attestation.
- Local live updates come over IPC channel `issues:changed`. Remote ones come from `issuesChanged` client events, which must be admitted by the allowlist in `src/renderer/src/runtime/runtime-client-events.ts:88-96`.
- New UI goes in `src/renderer/src/components/issues/`, and state in a new `issues` zustand slice.

**Workflow**

- PR linking and close-on-merge read PR refresh outcomes on the desktop. The observer is registered in Electron-side code and calls an Electron-free linker on the local runtime.
- Start work calls the existing `agent.launch` RPC, then `issues.startWork`.

## Code references

Back-link: [Scope & non-goals](logic.md#scope--non-goals).

### Shared contracts (T0)

| What                                           | Path                                                                    | Notes                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------- |
| Shared types                                   | create `src/shared/issues/issue-types.ts`                               | Every shape in Data models                               |
| Params schemas, method names, capability const | create `src/shared/rpc-contract/issues-params.ts`                       | One zod object per method                                |
| Prefix, id, slug and regex helpers             | create `src/shared/issues/issue-ids.ts`                                 | Pure functions                                           |
| Duplicate similarity                           | create `src/shared/issues/issue-similarity.ts`                          | Rule in Contracts                                        |
| `IssuesError` class                            | create `src/shared/issues/issues-error.ts`                              | Same shape as `LedgerError` (`src/shared/ledger.ts:196`) |
| Client event                                   | edit `src/shared/runtime-client-events.ts:14`                           | Add `issuesChanged`                                      |
| Capability                                     | edit `src/shared/protocol-version.ts` (literal list near `'ledger.v1'`) | Add `'issues.v1'`                                        |

### Main process (T1, T2)

| What                   | Path                                                                                                                                                                                                                                                       | Notes                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Store and migrations   | create `src/main/issues/issue-store.ts`, `issue-store-schema.ts`                                                                                                                                                                                           | Wraps `ScopedSqliteDatabase`                                                                                           |
| Service                | create `src/main/issues/issues-service.ts` plus focused siblings (`issues-claim.ts`, `issues-triage.ts`, `issues-decisions.ts`, `issues-labels-views.ts`, …)                                                                                               | Keep each file under about 400 lines                                                                                   |
| Project key resolution | create `src/main/issues/issue-project-resolution.ts`                                                                                                                                                                                                       | Reuse `LedgerCatalog` and the matching rules of `resolveLedgerOwner` (`src/main/ledger/ledger-owner-resolution.ts:22`) |
| Ledger conversion      | create `src/main/issues/ledger-conversion.ts`                                                                                                                                                                                                              | Reads ledger JSON files one by one; never writes them                                                                  |
| Ledger translation     | create `src/main/issues/ledger-translation.ts`                                                                                                                                                                                                             | `LedgerRequest` → service                                                                                              |
| PR linker              | create `src/main/issues/pr-issue-linking.ts`                                                                                                                                                                                                               | Pure linking and closing rules plus the call into the service                                                          |
| Runtime mixin          | create `src/main/runtime/quirky-runtime-issues.ts`; edit the mixin chain at `src/main/runtime/quirky-runtime-agent-transitions.ts:6`                                                                                                                       | Build only when `store.getDataFile()` is truthy, as at `quirky-runtime-ledger.ts:36-82`                                |
| Notifier hook          | edit `src/main/runtime/runtime-notifier-contract.ts:33` area, `src/main/window/runtime-window-lifecycle.ts:47` area                                                                                                                                        | `issuesChanged?(payload)` → `send('issues:changed', payload)`                                                          |
| Error mapping          | edit `src/main/runtime/rpc/errors.ts:185` area                                                                                                                                                                                                             | `IssuesError` → `errorResponse(id, meta, code, message, details)`, mirroring `LedgerError`                             |
| RPC methods            | create `src/main/runtime/rpc/methods/issues.ts`; edit `methods/index.ts`                                                                                                                                                                                   | `defineMethod` (`rpc/core.ts:171`), `permission: 'workspace'`                                                          |
| Classification         | edit `src/shared/public-rpc/method-classification.ts:146` area                                                                                                                                                                                             | Add `'issues.': legacy('issues')` next to `'ledger.'`; satisfies `src/main/runtime/rpc/public-method-coverage.test.ts` |
| Params catalog         | `src/shared/rpc-contract/rpc-params-catalog.generated.ts`, and `src/main/runtime/rpc/fork-rpc-params/fork-uncatalogued-methods.ts` if the generator requires it                                                                                            | Run `pnpm generate:rpc-params-catalog`; `pnpm verify:rpc-params-catalog` must pass                                     |
| Ledger RPC handlers    | edit `src/main/runtime/rpc/methods/ledger.ts`                                                                                                                                                                                                              | Route to translation when Issues is available                                                                          |
| PR observer seam       | edit `src/main/github/pr-refresh-coordinator.ts:33` (`setPRRefreshOutcomeObserver` becomes `addPRRefreshOutcomeObserver`, returning an unsubscribe) and `src/main/ipc/github-pr-refresh-handlers.ts:45` (keep the stats observer, add the issues observer) | Desktop-only: this code imports Electron                                                                               |

### CLI (T2)

| What       | Path                                                                                                                                                  | Notes                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Specs      | create `src/cli/specs/issue.ts`; edit `src/cli/specs/index.ts:61` (spread next to ledger)                                                             |                                                                                          |
| Handlers   | create `src/cli/handlers/issue.ts`, `issue-arguments.ts`, `issue-format.ts`, `issue-request.ts`; edit `src/cli/handler-group-manifest.ts:90-103` area | Copy the ledger layering                                                                 |
| Help       | create `src/cli/issue-flag-help.ts`; edit `src/cli/help.ts:206-211`, `src/cli/root-help-text-primary.ts:100-108`                                      |                                                                                          |
| Exit codes | edit `src/cli/public-cli/exit-codes.ts` (`LEGACY_CODE_TO_STABLE`) only if `ambiguous` needs a mapping                                                 | `ambiguous` → `invalid_argument` (2); `conflict` → 5; `not_found` → 3; `unavailable` → 6 |

### Skills and agent docs (T5)

| What              | Path                                                                                                    | Notes                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| New skill         | create `skill-guides/quirky-issues.md`, `skill-stubs/quirky-issues.md`, `skills/quirky-issues/SKILL.md` |                                                                             |
| Old skill         | edit `skill-guides/quirky-ledger.md` and its stub                                                       | Point at Issues; keep the stub, because stub migration is one-way           |
| Regenerated files | `src/cli/bundled-skill-guides.ts`, `resources/skills/current-manifest.json`                             | `pnpm generate:bundled-skill-guides`, `pnpm generate:skill-bundle-manifest` |
| AGENTS.md         | edit the "Typed Observations" section                                                                   | New commands and the end-of-task filing step                                |

### Renderer (T3, T4)

| What            | Path                                                                                                                                                                                                                                                                                                                                                                                                             | Notes                                                                                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preload bridge  | create `src/preload/api/issues-bridge.ts`; edit `src/preload/index.ts:97` area, `src/preload/api-types.ts`                                                                                                                                                                                                                                                                                                       | `issues.onChanged(cb)` over `issues:changed`                                                                                                                        |
| Web preload     | edit `src/renderer/src/web/web-preload-api.ts:72` area                                                                                                                                                                                                                                                                                                                                                           | `issues.onChanged` as a no-op; web clients get remote events                                                                                                        |
| Renderer client | create `src/renderer/src/runtime/runtime-issues-client.ts`                                                                                                                                                                                                                                                                                                                                                       | Typed wrappers over `callRuntimeRpc`; `issues.v1` probe with old-host fallback                                                                                      |
| Renderer slice  | create `src/renderer/src/store/slices/issues.ts`; edit `store/index.ts:54,146`, `store/types.ts:52,104`                                                                                                                                                                                                                                                                                                          |                                                                                                                                                                     |
| Remote events   | edit the allowlist in `src/renderer/src/runtime/runtime-client-events.ts:88-96`, and `src/renderer/src/hooks/ipc-events/runtime-client-ipc-bridge.ts` near line 120                                                                                                                                                                                                                                              |                                                                                                                                                                     |
| Top-level view  | edit `src/shared/ui-chrome-types.ts`, `src/shared/top-level-view.ts`, `src/shared/rpc-contract/client-ui-params.ts:53,126`, `src/main/persistence/applying-settings/ui-selection-normalization.ts`, `src/renderer/src/app-shell/AppWorkspaceShell.tsx`; replace `store/slices/ui/ui-slice-ledger-page-actions.ts` and `ui-slice-contract-ledger-page.ts` with issues equivalents and update `store/slices/ui.ts` | Add `'issues'` to `TopLevelView` and `RightSidebarTab`. Keep `'ledger'` accepted in persisted values and the client-ui params enums, and normalize it to `'issues'` |
| Page openers    | edit `SidebarNav.tsx:112-131` (with badge), `WorktreeList.tsx:186-206`, `worktree-list/rows/repo-header-project-actions.tsx:124`, `worktree-list/rows/project-group-header-actions.tsx:73`, `app-shell/app-command-handlers.ts:371`                                                                                                                                                                              | "Open issues" replaces "Open ledger"                                                                                                                                |
| Right sidebar   | edit `use-right-sidebar-activity-items.ts:133-138`, `right-sidebar-panel-content.tsx:15,48-49`, `activity-bar-buttons.tsx`, `src/renderer/src/store/right-sidebar-route.ts:52`                                                                                                                                                                                                                                   | New numeric `badgeCount` field on activity items                                                                                                                    |
| Keybindings     | edit `src/shared/keybindings/definitions-core-1.ts:185-192`, `types.ts:42`, `action-catalog.ts:85`                                                                                                                                                                                                                                                                                                               | Keep the action id `view.ledger` so user rebinds survive; retitle it "Open Issues", give it a default binding, and add `issues.create` with one too                 |
| Issues UI       | create `src/renderer/src/components/issues/**`                                                                                                                                                                                                                                                                                                                                                                   | See Screens mapping                                                                                                                                                 |
| Settings        | replace `components/settings/RepositoryLedgerSection.tsx` with `RepositoryIssuesSection.tsx`; edit `RepositoryPane.tsx`, `repository-settings-targets.ts`, `repository-search.ts`, `repository-ledger-search-entries.ts`                                                                                                                                                                                         | Prefix and stale days                                                                                                                                               |
| Localization    | `src/renderer/src/i18n/locales/en.json`, `en-runtime-required.json`                                                                                                                                                                                                                                                                                                                                              | Run `pnpm sync:localization-catalog` and `pnpm sync:localization-runtime-catalog`; the verify scripts must pass                                                     |
| Old ledger UI   | delete `components/ledger/**` except `ledger-retention-notice-copy.ts`; delete `components/right-sidebar/Ledger*`, `ledger-panel-*` and `use-ledger-owner-name.ts`; delete `store/slices/ledger.ts`                                                                                                                                                                                                              | Removal dialogs keep working (fence)                                                                                                                                |

## Contracts & interfaces

Back-link: [Behavior & scenarios](logic.md#behavior--scenarios).

### Identity, keys and IDs

Back-links: [Conceptual model](logic.md#conceptual-model), SC-12 and SC-13 in [Behavior & scenarios](logic.md#behavior--scenarios).

**Project keys**

- A git project's key is `project:<projectId>`. A folder workspace's key is `folder:<folderWorkspaceId>`.
- `resolveProjectKey(target)` returns exactly one key:
  - A workspace target resolves exactly as `resolveLedgerOwner` does for projects. A folder workspace id, raw or `folder:`-prefixed, resolves to its folder key.
  - A group target is `invalid_argument` with the message "Pick a project in this group".
  - Two candidates give `ambiguous`. No match gives `not_found`.
- `resolveProjectKeys(target)` serves combined views (list, triage, summary, decision list, labels list, views list). A group target expands to the keys of every project and folder workspace in it and its descendant groups. Any other target gives the single key.
- Create, claim, settings, decision create, label set and view save use `resolveProjectKey`.

**Identity succession**

- Each `projects` row records `sourceRepoIds`.
- At startup, and whenever the catalog changes, any row whose project id is no longer live is remapped to the single live project with the same `sourceRepoIds`. The old key goes into `project_key_aliases`, so lookups by the old key still work.
- Rows with zero or several matches stay as they are and show under their old key.

**Internal identity**

- Each issue and decision has an immutable `uid` (UUID). Relations, links, activity, aliases and claims reference the `uid`, never the display id.

**Display ids**

- An issue's display id is `<prefix>-<number>`; a decision's is `<prefix>-D<number>`.
- `number` comes from per-project sequences, which are never reused.

**Prefixes**

- Prefixes are **unique across the profile's store**.
- The default comes from `deriveIssuePrefix(displayName)`. If that prefix is taken, append the smallest integer from 2 that frees it: `QRK`, `QRK2`. The result must still match `^[A-Z][A-Z0-9]{1,5}$`.
- `setSettings` with a prefix another project holds throws `conflict`.
- Changing a prefix records every display id the project had under the old prefix as an alias, so `QRK-42` still resolves after a rename to `QK`.

**Lookup** of a reference string (`IssueRef.id`, CLI `<id>`), first match wins:

1. An exact display id or alias within the target project's keys, when a target is given.
2. An exact display id whose prefix belongs to exactly one project in the store. Prefixes are unique, so this is unambiguous.
3. An alias, legacy ones such as `bug-12` included, that exists in exactly one project. Several projects holding it gives `ambiguous`, with the candidates in `details.candidates`.

**Default prefix rule** (`deriveIssuePrefix`), with examples as CONTRACT:

1. Skip leading characters until the first ASCII letter.
2. Take that letter, then the following consonants (letters other than AEIOU, and digits) in order, until there are 3 characters.
3. If there are fewer than 3, pad with the remaining letters in order.
4. Uppercase the result. If it is shorter than 2 characters, return `ISS`.

| Input         | Prefix |
| ------------- | ------ |
| `quirky`      | `QRK`  |
| `notes`       | `NTS`  |
| `Agent Isles` | `AGN`  |
| `ab`          | `AB`   |
| `x`           | `ISS`  |
| `123app`      | `APP`  |
| empty         | `ISS`  |

### IssuesService

The service lives in `src/main/issues/issues-service.ts`.

- Every mutating method takes an `IssueActor`, runs as one SQLite transaction, and returns the updated record plus the store's new `revision`.
- Errors are `IssuesError(code: IssuesErrorCode, message, details?)`.

CONTRACT:

```
class IssuesService {
  constructor(opts: { db: IssueStore; catalog: () => LedgerCatalog | Promise<LedgerCatalog>; ledgerDirectory?: string; now?: () => number })
  resolveProjectKey(target: IssueTarget): Promise<string>
  resolveProjectKeys(target: IssueTarget): Promise<string[]>
  list(q: IssueListQuery): Promise<IssueListResult>
  get(ref: IssueRef): Promise<IssueDetail>
  create(input: IssueCreateInput, actor: IssueActor): Promise<IssueCreateResult>
  update(input: IssueUpdateInput, actor: IssueActor): Promise<IssueMutationResult>
  comment(input: IssueCommentInput, actor: IssueActor): Promise<IssueMutationResult>
  relate(input: IssueRelateInput, actor: IssueActor): Promise<IssueMutationResult>
  link(input: IssueLinkInput, actor: IssueActor): Promise<IssueMutationResult>
  startWork(input: IssueStartWorkInput, actor: IssueActor): Promise<IssueMutationResult>
  claim(input: IssueClaimInput, actor: IssueActor): Promise<IssueClaimResult>
  triage(q: IssueTriageQuery): Promise<IssueTriageResult>
  markTriageSeen(input: IssueTriageSeenInput): Promise<void>
  undo(input: IssueUndoInput, actor: IssueActor): Promise<IssueMutationResult>
  summary(q: IssueSummaryQuery): Promise<IssueSummary>
  getSettings(projectKey: string): Promise<IssueProjectSettings>
  setSettings(input: IssueSettingsInput, actor: IssueActor): Promise<IssueProjectSettings>
  listLabels(q: { target: IssueTarget }): Promise<IssueLabel[]>
  setLabel(input: IssueLabelSetInput): Promise<IssueLabel>
  listViews(q: { target: IssueTarget }): Promise<IssueSavedView[]>
  saveView(input: IssueViewSaveInput): Promise<IssueSavedView>
  deleteView(input: { id: string }): Promise<void>
  listDecisions(q: { target: IssueTarget }): Promise<DecisionRecord[]>
  getDecision(ref: IssueRef): Promise<DecisionDetail>
  createDecision(input: DecisionCreateInput, actor: IssueActor): Promise<DecisionMutationResult>
  updateDecision(input: DecisionUpdateInput, actor: IssueActor): Promise<DecisionMutationResult>
  convertLedgers(): Promise<LedgerConversionSummary>
  onChange(listener: (e: { projectKeys: string[]; revision: number }) => void): () => void
}
```

**Creation and status**

- A new issue starts in `triage` when the actor is an agent or an unknown agent, and in `backlog` when the actor is human. A human may pass `status: 'todo'`.
- `cancelReason` is required whenever status becomes `canceled`, and is cleared on any other status.
- Any actor may set any status.
- An edit never moves an issue back to `triage`.
- Moving to `done` or `canceled` clears `workedBy`.

**Duplicate check on create**

- Candidates are the target project's issues that are not `done` or `canceled`, plus those that closed within 30 days.
- `issuesLookDuplicate(a, b)` is true when:
  - the normalized-title token sets have Jaccard ≥ 0.6, or containment `|A∩B| / min(|A|,|B|)` ≥ 0.8 with `min(|A|,|B|)` ≥ 3, or
  - both have a location with the same path and line.
- Normalizing a title means: lowercase; split on non-alphanumerics; drop a fixed stopword list (`a an the of on in at to for and or with is are be by from`); strip a trailing `s` from tokens longer than 3 characters.
- CONTRACT: "Remote install lock flake" vs "Remote install lock flakes on first pair" → true (tokens {remote, install, lock, flake} vs {remote, install, lock, flake, first, pair}); "Reattach quarantine armed on 1 of 4 PTY-swap paths" vs "Evaluate focused handoffs" → false.
- **Agent or unknown-agent create, `notDuplicate` not true, at least one match:** nothing is written. The result is `{ kind: 'duplicates', matches }`, and a match closed in the last 30 days carries `possibleRegression: true`.
- **Agent create with `notDuplicate: true`:** the issue is created, and a `related` relation is added to every current match, in one transaction (SC-2 b).
- **Human create:** always saves, and returns `{ kind: 'created', issue, similar: matches }`.
- **Created bug with no location or description:** `hint` is "Bugs with a location and description are easier to act on." (SC-1).

**Relations**

- Both ends must be in the same project and must be different issues. Otherwise `invalid_argument`.
- Adding `duplicate_of` atomically sets the source to `canceled` with reason `duplicate` and writes one `relation` and one `status` activity row.
- Removing `duplicate_of` changes no status.
- `blocks` from A to B makes B not ready while A is not `done` or `canceled`.
- Each relation is stored once. Each record reports it with a `direction`.

**startWork** (renderer Start work, SC-6 and SC-7), in one transaction:

- set status `in_progress`;
- set `workedBy` to the agent actor built from `input.agent` and `input.session`;
- add `linkedWork` entries for the worktree (if given) and the session;
- write one `claim` activity row.

**claim** (SC-5), in one `BEGIN IMMEDIATE` transaction:

- Picks the issue in `todo` for the project with the highest priority, then the lowest number, that no `blocks` relation from an open issue holds back.
- Sets `in_progress`, sets `workedBy` to the claiming actor, adds a `session` link from the actor's session ref when there is one, and writes a `claim` activity row.
- Returns `{ issue: null }` when nothing is ready.
- Two concurrent claims never return the same issue.

**Triage**

- Items are issues in `triage`, plus `backlog` issues with `lastTouchedAt < now − staleDays × 86 400 000`, tagged `stale: true`.
- Each item carries `duplicateHint`: up to 3 other non-canceled issues where `issuesLookDuplicate` is true.
- Keep on a stale item is `update({ id, keep: true })`. It sets `lastTouchedAt = now` and leaves the status alone.
- `changedByAgents` lists `status` activity rows by agent or unknown-agent actors since the project's `triageSeenAt`: from `triage` to `backlog` or `todo`, or to `done` or `canceled`. Newest first, at most 50.
- `summary().perProject[].triageCount` counts triage items plus stale items, never `changedByAgents`.

**Undo**

- Allowed only on a `status` activity row.
- Restores the row's `from.status` and `from.cancelReason`, and writes an `undo` row.
- Throws `conflict` if the issue's status changed after that row.

**Labels**

- Each project has a catalog of labels with names and colors.
- Creating or updating an issue with an unknown label name adds it to the catalog. The color is `ISSUE_LABEL_COLORS[hash(name) % 8]`, from the fixed palette `gray red orange yellow green teal blue purple`, which the renderer maps to design tokens.
- `setLabel` changes a color.
- Label names are trimmed and case-insensitively unique per project.

**Saved views**

- Stored per project in the store, so every client sees the same ones.
- A view is a name plus an `IssueListQuery` filter, minus `target` and `limit`.

**Decisions**

- Create defaults to `proposed`.
- `superseded` requires `supersededBy`, which must name another decision in the same project; otherwise `invalid_argument`.
- `ifRevision` gives the same optimistic concurrency as issues.
- History lives in activity rows tied to the decision's `uid` (types `created`, `converted`, `edit`, `status`).

**General**

- `lastTouchedAt` updates on every mutation, comments included.
- `onChange` fires once per committed transaction, with the affected keys and the store revision. The revision is a monotonic integer kept in `meta`.
- A stale `ifRevision` throws `conflict` with `details.current`, the current `IssueRecord` or `DecisionRecord`. The renderer reads `details.current` for the Keep yours / Take theirs picker (SC-11).
- Unknown references throw `not_found`.
- If the store can't open, every method throws `unavailable`. Startup still completes, as with `LedgerRuntimeService`'s `initializationError`.

### Actor attribution (runtime mixin and RPC handlers)

Back-link: [Key decisions & rationale](logic.md#key-decisions--rationale).

These are verified rules. `ctx.caller` is an `RpcCallerIdentity` (`src/main/runtime/rpc/rpc-caller-identity.ts`), and `ctx.orchestrationCompatibilityEvidence` is the envelope.

1. If the evidence verifies (`verifyOrchestrationCompatibilityCaller`, the same steps as `quirky-runtime-ledger.ts:57-71`, including `isTuiAgent(pty.launchAgent)`), the actor is `{ kind: 'agent', tool: pty.launchAgent, model, session: { terminalHandle, paneKey, agentSessionId? }, worktreeId, branch, commit }`.
   - `model` is the session's known model, or `null`.
   - `worktreeId` and `branch` come from the PTY's worktree. `commit` is that worktree's HEAD, or omitted if it can't be read cheaply.
2. Otherwise, if `ctx.caller?.kind` is `'desktop'` or `'paired-device'`, the actor is `{ kind: 'human' }`.
3. Otherwise, the actor is `{ kind: 'unknown-agent' }` (a `local-cli` caller without verified evidence). Workspace fields come from the request's workspace target when there is one.

A `quirky issue` run against a paired environment authenticates as a paired device, so it's attributed as human. Record this limitation in the PR.

### CLI contract (`quirky issue`)

Back-links: SC-1, SC-2 and SC-5 in [Behavior & scenarios](logic.md#behavior--scenarios).

**Request path.** Every handler:

1. resolves the target: `--workspace <sel>`, `--project <key>` or `--group <sel>`. Default is the current worktree, via `resolveCurrentWorktreeSelector(ctx.cwd, ctx.client)`, as `src/cli/handlers/ledger-arguments.ts` does;
2. calls `status.get` and requires `issues.v1`. If it's missing, throw code `unavailable` with "This host runs an older Quirky without Issues; update it, or use `quirky ledger`.";
3. calls the method with `createOrchestrationCompatibilityEnvelope(process.env)` as the third argument, as `src/cli/handlers/ledger-request.ts` does.

**Output.** JSON uses `printResult` (`src/cli/format.ts:69`). Text output is formatted in `issue-format.ts`.

| Command                                                                                                                                         | Method                                      | Notes                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue list [--status s,…] [--kind k,…] [--priority p,…] [--label l,…] [--text t]`                                                              | `issues.list`                               | One line per issue: `QRK-42  [In Progress] !! Bug  Title  (labels)`                                                                             |
| `issue show <id>`                                                                                                                               | `issues.get`                                | Issue plus activity                                                                                                                             |
| `issue create --kind <k> --title <t> [--description] [--priority] [--label …] [--location path[:line]] [--not-duplicate]`                       | `issues.create`                             | On duplicates, print the matches plus how to comment or re-file, and exit 5 (`conflict`). Print `hint` on stderr                                |
| `issue update <id> [--title] [--description] [--kind] [--priority] [--label …] [--location] [--status s] [--cancel-reason r] [--if-revision n]` | `issues.update`                             |                                                                                                                                                 |
| `issue comment <id> --body <text>`                                                                                                              | `issues.comment`                            |                                                                                                                                                 |
| `issue relate <id> --duplicate-of <id> \| --related <id> \| --blocks <id> [--remove]`                                                           | `issues.relate`                             |                                                                                                                                                 |
| `issue next [--claim]`                                                                                                                          | `issues.list` (ready only) / `issues.claim` | Without `--claim`, show the top ready issue without claiming it. With `--claim`, claim it. Print "No ready issue" and exit 0 when there is none |
| `issue triage`                                                                                                                                  | `issues.triage`                             |                                                                                                                                                 |
| `issue decision list` / `show <id>` / `create --title … [--context] [--decision] [--consequences] [--status]` / `update <id> …`                 | `issues.decisions.*`                        |                                                                                                                                                 |

## Data models / schemas

Back-links: [Conceptual model](logic.md#conceptual-model), [Glossary](logic.md#glossary).

These shapes are pinned in `src/shared/issues/issue-types.ts` unless noted. The store, RPC, CLI and renderer tasks build against them in parallel.

SCHEMA:

```
type IssueKind = 'bug' | 'task' | 'test_gap' | 'idea'
type IssueStatus = 'triage' | 'backlog' | 'todo' | 'in_progress' | 'done' | 'canceled'
type IssueCancelReason = 'wont_do' | 'duplicate' | 'already_fixed' | 'cannot_reproduce'
type IssuePriority = 'urgent' | 'high' | 'medium' | 'low' | 'none'      // rank 0..4
type IssueRelationKind = 'duplicate_of' | 'related' | 'blocks'
type DecisionStatus = 'proposed' | 'accepted' | 'rejected' | 'superseded'
type IssueLabelColor = 'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'purple'

type IssueLocation = { path: string; line?: number }
type IssueSessionRef = { terminalHandle?: string; paneKey?: string; agentSessionId?: string; worktreeId?: string }
type IssueActor =
  | { kind: 'human' }
  | { kind: 'agent'; tool: string; model: string | null; session: IssueSessionRef; worktreeId?: string; branch?: string; commit?: string }
  | { kind: 'unknown-agent'; worktreeId?: string; branch?: string; commit?: string }

type IssueLabel = { name: string; color: IssueLabelColor }
type IssueRelation = { kind: IssueRelationKind; otherId: string /* display id */; direction: 'out' | 'in' }
type IssueLinkedWork =
  | { kind: 'worktree'; worktreeId: string; name: string; branch?: string }
  | { kind: 'pr'; provider: 'github'; number: number; url: string; title: string; state: 'open'|'closed'|'merged'|'draft'; checks?: 'success'|'failure'|'pending'|'none'; via: 'started'|'branch'|'title'|'body' }
  | { kind: 'session'; session: IssueSessionRef; label: string }

type IssueRecord = {
  uid: string                // immutable
  id: string                 // display id, QRK-42
  projectKey: string
  number: number
  kind: IssueKind
  title: string
  description: string        // markdown; '' when absent
  status: IssueStatus
  cancelReason: IssueCancelReason | null
  priority: IssuePriority
  labels: IssueLabel[]
  location: IssueLocation | null
  relations: IssueRelation[]
  linkedWork: IssueLinkedWork[]
  filedBy: IssueActor
  workedBy: IssueActor | null
  aliases: string[]          // e.g. ['bug-12', 'QRK-7' after a prefix change]
  revision: number           // per issue, starts at 1
  createdAt: number; updatedAt: number; lastTouchedAt: number   // epoch ms
}
type IssueActivity = {
  id: string; subjectUid: string; subjectId: string; at: number; actor: IssueActor
  type: 'created' | 'converted' | 'comment' | 'status' | 'edit' | 'relation' | 'link' | 'claim' | 'undo'
  body?: string                                          // comment markdown
  from?: Record<string, unknown>; to?: Record<string, unknown>   // changed fields only
}
type IssueDetail = { issue: IssueRecord; activity: IssueActivity[] }
type DecisionRecord = {
  uid: string; id: string; projectKey: string; number: number; title: string
  status: DecisionStatus; supersededBy: string | null    // display id
  context: string; decision: string; consequences: string
  relatedIssueIds: string[]; filedBy: IssueActor; aliases: string[]
  revision: number; createdAt: number; updatedAt: number
}
type DecisionDetail = { decision: DecisionRecord; activity: IssueActivity[] }
type IssueProjectSettings = { projectKey: string; prefix: string; staleDays: number; triageSeenAt: number | null }
type IssueSavedView = { id: string; projectKey: string; name: string; filter: Omit<IssueListQuery, 'target' | 'limit'>; createdAt: number }
type IssueTriageItem = { issue: IssueRecord; stale: boolean; duplicateHint: { id: string; title: string; status: IssueStatus }[] }
type IssueTriageResult = { items: IssueTriageItem[]; changedByAgents: { activity: IssueActivity; issue: IssueRecord }[] }
type IssueSummary = { revision: number; perProject: { projectKey: string; prefix: string; triageCount: number; openCount: number }[]; lastConversion: LedgerConversionSummary | null }
type LedgerConversionSummary = { at: number; converted: number; skipped: number; fromGroup: { issueId: string; groupName: string }[]; unplaced: { ledgerId: string; entryId: string | null; reason: string }[]; aliasCollisions: { alias: string; storedAs: string }[] }
type IssuesErrorCode = 'not_found' | 'ambiguous' | 'conflict' | 'invalid_argument' | 'unavailable'
type IssueListResult = { issues: IssueRecord[]; revision: number; projectKeys: string[] }
type IssueCreateResult = { kind: 'created'; issue: IssueRecord; similar: IssueRecord[]; hint?: string } | { kind: 'duplicates'; matches: { issue: IssueRecord; possibleRegression: boolean }[] }
type IssueMutationResult = { issue: IssueRecord; revision: number }
type DecisionMutationResult = { decision: DecisionRecord; revision: number }
type IssueClaimResult = { issue: IssueRecord | null; revision: number }
```

SCHEMA (`src/shared/rpc-contract/issues-params.ts`; zod objects named `<Name>Schema`, with types exported via `z.infer` under these names; fields optional unless marked):

```
IssueTarget          = { workspace?: string; project?: string; group?: string }   // at most one. Renderer always sends one; CLI fills the current workspace
IssueListQuery       = { target: IssueTarget; status?: IssueStatus[]; kind?: IssueKind[]; priority?: IssuePriority[]; label?: string[]; filedBy?: ('human'|'agent')[]; worktreeId?: string; text?: string; readyOnly?: boolean; limit?: number /* 1..2000, default 500 */ }
IssueRef             = { id: string /* required */; target?: IssueTarget }
IssueCreateInput     = { target: IssueTarget; kind: IssueKind /* req */; title: string /* req, 1..300 */; description?: string; priority?: IssuePriority; labels?: string[]; location?: string /* "path" | "path:line" */; notDuplicate?: boolean; status?: 'backlog' | 'todo' }
IssueUpdateInput     = { id: string /* req */; target?: IssueTarget; ifRevision?: number; title?: string; description?: string; kind?: IssueKind; priority?: IssuePriority; labels?: string[]; location?: string | null; status?: IssueStatus; cancelReason?: IssueCancelReason; keep?: boolean }
IssueCommentInput    = { id: string /* req */; target?: IssueTarget; body: string /* req, 1..20000 */ }
IssueRelateInput     = { id: string /* req */; target?: IssueTarget; relation: IssueRelationKind /* req */; otherId: string /* req */; remove?: boolean }
IssueLinkInput       = { id: string /* req */; target?: IssueTarget; work: IssueLinkedWork /* req */; remove?: boolean }
IssueStartWorkInput  = { id: string /* req */; target?: IssueTarget; agent: string /* req, tool id e.g. 'claude' */; session: IssueSessionRef /* req */; sessionLabel: string /* req */; worktree?: { worktreeId: string; name: string; branch?: string } }
IssueClaimInput      = { target: IssueTarget }
IssueTriageQuery     = { target: IssueTarget }
IssueTriageSeenInput = { target: IssueTarget }
IssueUndoInput       = { activityId: string /* req */ }
IssueSummaryQuery    = { target: IssueTarget }
IssueSettingsGetInput= { projectKey: string /* req */ }
IssueSettingsInput   = { projectKey: string /* req */; prefix?: string /* ^[A-Z][A-Z0-9]{1,5}$ */; staleDays?: number /* int 1..3650 */ }
IssueLabelListInput  = { target: IssueTarget }
IssueLabelSetInput   = { target: IssueTarget; name: string /* req */; color: IssueLabelColor /* req */ }
IssueViewListInput   = { target: IssueTarget }
IssueViewSaveInput   = { target: IssueTarget; id?: string; name: string /* req, 1..80 */; filter: object /* IssueListQuery minus target/limit */ }
IssueViewDeleteInput = { id: string /* req */ }
DecisionListInput    = { target: IssueTarget }
DecisionGetInput     = { id: string /* req */; target?: IssueTarget }
DecisionCreateInput  = { target: IssueTarget; title: string /* req, 1..300 */; context?: string; decision?: string; consequences?: string; status?: DecisionStatus; supersededBy?: string; relatedIssueIds?: string[] }
DecisionUpdateInput  = { id: string /* req */; target?: IssueTarget; ifRevision?: number; title?: string; status?: DecisionStatus; supersededBy?: string | null; context?: string; decision?: string; consequences?: string; relatedIssueIds?: string[] }
```

**RPC method names**, exported as the const `ISSUES_RPC_METHOD` in `issues-params.ts`, each paired with its params:

| Method                    | Params                  |
| ------------------------- | ----------------------- |
| `issues.list`             | `IssueListQuery`        |
| `issues.get`              | `IssueRef`              |
| `issues.create`           | `IssueCreateInput`      |
| `issues.update`           | `IssueUpdateInput`      |
| `issues.comment`          | `IssueCommentInput`     |
| `issues.relate`           | `IssueRelateInput`      |
| `issues.link`             | `IssueLinkInput`        |
| `issues.startWork`        | `IssueStartWorkInput`   |
| `issues.claim`            | `IssueClaimInput`       |
| `issues.triage`           | `IssueTriageQuery`      |
| `issues.triageSeen`       | `IssueTriageSeenInput`  |
| `issues.undo`             | `IssueUndoInput`        |
| `issues.summary`          | `IssueSummaryQuery`     |
| `issues.settings.get`     | `IssueSettingsGetInput` |
| `issues.settings.set`     | `IssueSettingsInput`    |
| `issues.labels.list`      | `IssueLabelListInput`   |
| `issues.labels.set`       | `IssueLabelSetInput`    |
| `issues.views.list`       | `IssueViewListInput`    |
| `issues.views.save`       | `IssueViewSaveInput`    |
| `issues.views.delete`     | `IssueViewDeleteInput`  |
| `issues.decisions.list`   | `DecisionListInput`     |
| `issues.decisions.get`    | `DecisionGetInput`      |
| `issues.decisions.create` | `DecisionCreateInput`   |
| `issues.decisions.update` | `DecisionUpdateInput`   |

`issues.settings.get` returns `IssueProjectSettings`. It also exports `ISSUES_RUNTIME_CAPABILITY = 'issues.v1'`.

**Events**

- Client event (`src/shared/runtime-client-events.ts`): `{ type: 'issuesChanged'; projectKeys: string[]; revision: number }`.
- Local IPC channel `issues:changed`, with the same payload minus `type`.

**Wire errors.** `IssuesError` maps to an RPC error with `code`, `message`, and `data = details`. In the renderer, `unwrapRuntimeRpcResult` surfaces `code` and `data`. Read `data.current` on `conflict`.

**SQLite schema v1** (`issue-store-schema.ts`, a guide). The implementer may adjust columns, but not the shared shapes above.

| Table                 | Columns                                                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `meta`                | `key PK`, `value`                                                                                                                                                                                                                                      |
| `projects`            | `project_key PK`, `prefix UNIQUE`, `stale_days`, `triage_seen_at`, `next_issue_seq`, `next_decision_seq`, `source_repo_ids_json`                                                                                                                       |
| `project_key_aliases` | `old_key PK`, `project_key`                                                                                                                                                                                                                            |
| `issues`              | `uid PK`, `project_key`, `number`, `kind`, `title`, `description`, `status`, `cancel_reason`, `priority`, `location_json`, `filed_by_json`, `worked_by_json`, `revision`, `created_at`, `updated_at`, `last_touched_at`; `UNIQUE(project_key, number)` |
| `labels`              | `project_key`, `name_lower`, `name`, `color`; `PK(project_key, name_lower)`                                                                                                                                                                            |
| `issue_labels`        | `issue_uid`, `name_lower`                                                                                                                                                                                                                              |
| `relations`           | `from_uid`, `kind`, `to_uid`; `UNIQUE` across all three                                                                                                                                                                                                |
| `links`               | `issue_uid`, `link_key`, `work_json`; `UNIQUE(issue_uid, link_key)`                                                                                                                                                                                    |
| `aliases`             | `project_key`, `alias`, `subject_uid`; `PK(project_key, alias)`                                                                                                                                                                                        |
| `activity`            | `id PK`, `subject_uid`, `at`, `actor_json`, `type`, `body`, `from_json`, `to_json`                                                                                                                                                                     |
| `decisions`           | (decision columns)                                                                                                                                                                                                                                     |
| `saved_views`         | `id PK`, `project_key`, `name`, `filter_json`, `created_at`                                                                                                                                                                                            |
| `ledger_conversions`  | `ledger_id`, `entry_id`, `subject_uid`; `PK(ledger_id, entry_id)`                                                                                                                                                                                      |

Index `issues(project_key, status)`.

### Ledger conversion

Back-links: SC-12 and SC-13 in [Behavior & scenarios](logic.md#behavior--scenarios).

**Reading**

- Conversion reads ledger files **one file at a time** from the ledger directory (`ledgerDirectoryForStore`, `src/main/ledger/ledger-service.ts:277`). Each record is parsed and validated with the existing validators (`src/main/ledger/ledger-record-validation.ts`), called read-only.
- A file that fails to parse or validate is recorded in `unplaced` with `entryId: null` and skipped. One bad file never blocks the others or Issues itself.
- Conversion never writes, renames or locks ledger files. It doesn't depend on `LedgerStore` loading.

**Idempotency**

- Each converted entry is recorded in `ledger_conversions`, keyed by ledger id and entry id.
- Entries already converted are skipped. Conversion runs at every startup, and again when the catalog first becomes available. Entries an older app version filed after a downgrade are picked up.

**Owner mapping**

- A project owner maps to `project:<id>`.
- A group with exactly one member project or folder workspace maps to that member.
- Any other group maps to its first member project in catalog order, with label `from-group`, and is listed in `fromGroup`.
- A detached ledger (`owner: null`) maps to the live project matching `formerOwner`. If there's none, it's unplaced.

**Field mapping**

| Ledger                                                     | Issues                                      |
| ---------------------------------------------------------- | ------------------------------------------- |
| Type: bug, deferred, test-gap, proposal                    | kind: Bug, Task, Test gap, Idea             |
| Type: decision                                             | decision record                             |
| State: open, resolved, archived                            | status: backlog, done, canceled (`wont_do`) |
| Severity or priority: critical, high, medium, low, missing | priority: urgent, high, medium, low, none   |
| Decision status                                            | maps 1:1                                    |

**Content mapping**

- `title` carries over.
- `description` is the entry's `description` followed by a labeled paragraph for every other non-empty text field: `**Why deferred:** …`, `**Reason skipped:** …`, `**Context:** …`, `**Recommendation:** …`, `**Decision:** …`, `**Consequences:** …`.
- For decisions, `context`, `decision` and `consequences` map to their own fields.
- `file` and `file_under_test` become the location. Either is a `path:line` string or a structured `LedgerLocation`, taking its `path` and `line`.
- History becomes activity rows: a `converted` row first, then one row per history item with its original timestamp and actor kind.

**Numbering and aliases**

- The new number is the project's next sequence, not the old number.
- The alias is the old entry id (`bug-12`). If that alias already exists in the project (a group ledger and a project ledger can both hold `bug-1`), it's stored as `bug-1@<first 8 chars of ledgerId>` and recorded in `aliasCollisions`.

**Summary.** The conversion summary is saved in `meta.last_conversion` and returned by `issues.summary`.

### Ledger translation

Back-links: SC-14 and SC-15 in [Behavior & scenarios](logic.md#behavior--scenarios).

`ledger-translation.ts` maps `LedgerRequest` operations onto the service. It is active only while `IssuesService` is available. Otherwise the old ledger handling runs unchanged.

**Building a `LedgerEntry` from an issue**

| LedgerEntry field        | Value                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`                     | the display id                                                                                                                    |
| `type`                   | bug, deferred, test-gap or proposal, from kind                                                                                    |
| `sequence`               | `number`                                                                                                                          |
| `revision`               | `revision`                                                                                                                        |
| `state`                  | `open` for triage, backlog, todo and in_progress; `resolved` for done; `archived` for canceled                                    |
| `reviewed`               | `status !== 'triage'`                                                                                                             |
| `origin`                 | `{ workspaceId: filedBy.worktreeId, branch: filedBy.branch }`                                                                     |
| `createdAt`, `updatedAt` | ISO strings                                                                                                                       |
| `history`                | `[]`                                                                                                                              |
| `latestContentActor`     | `filedBy` mapped to `LedgerActor`                                                                                                 |
| `content`                | `{ title, description }`, plus `severity` for bugs (mapped back), `priority` for tasks, and `file` (location string) when present |

Decisions map to `type: 'decision'`, with `content: { title, context, decision, consequences, status }`.

**Operation mapping**

| Ledger op                                                       | Translated to                                                                                                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file`                                                          | Decision type → `createDecision`. Any other type → `create` with the actor from attribution and `notDuplicate: false`. If duplicates come back, the response has no `entry`, and `matches` carries the matches as entries |
| `list`                                                          | `list`, honoring `type` and `state` filters through the mapping above                                                                                                                                                     |
| `review`                                                        | `triage`. Candidates come from items, with `stale` copied and `reason: 'unreviewed'`                                                                                                                                      |
| `show`                                                          | `get` or `getDecision`                                                                                                                                                                                                    |
| `edit`                                                          | `update` or `updateDecision`. Content keys map back (`title`, `description`, `severity`/`priority` → `priority`, `file` → `location`). `ifRevision` maps to the issue revision                                            |
| `state`                                                         | `update` status: open → backlog, resolved → done, archived → canceled (`wont_do`)                                                                                                                                         |
| `catalog` (UI)                                                  | one `LedgerSummary` per project key with issues: `ledgerId = projectKey`, owner from the catalog, `entryCount = openCount`                                                                                                |
| `approve` (UI)                                                  | `update` from triage to backlog                                                                                                                                                                                           |
| `bulk-state` (UI)                                               | status updates as for `state`                                                                                                                                                                                             |
| `settings` (UI)                                                 | `setSettings({ staleDays })`                                                                                                                                                                                              |
| `removal-preview`                                               | the old ledger store, unchanged (fence)                                                                                                                                                                                   |
| `revert`, `import`, `delete-entries`, `delete-ledger`, `attach` | `LedgerError('unsupported', 'Update Quirky to use Issues for this action')`                                                                                                                                               |

## DO-NOT-CHANGE fences

Back-link: [Scope & non-goals](logic.md#scope--non-goals).

- **`src/main/ledger/**` store, persistence and validation code.** Conversion has to read the old files exactly as an older app wrote them, and a downgraded app must still open them. Only additive, read-only helpers are allowed.
- **`src/cli/handlers/ledger*.ts` and `src/cli/specs/ledger.ts`.** These are the alias path for old skills. They must keep calling `ledger.request` unchanged so they work against old and new hosts alike.
- **The `ledger.request` and `ledger.ui` zod schemas and the attestation code** (`src/main/runtime/rpc/ledger-ui-attestation.ts`, `src/shared/ledger-ui-attestation.ts`). Older clients send exactly these shapes, and changing them breaks mixed-version use (SC-14, SC-15).
- **The repo and project-group removal flow:**
  - `src/main/ipc/repos/ledger-removal-guard.ts`
  - `src/main/ledger/ledger-removal-preview.ts`
  - `src/main/runtime/runtime-ledger-catalog-removal.ts`
  - `RemoveFolderDialog.tsx` and `ProjectGroupDeleteDialog.tsx`
  - `use-project-group-dialogs.ts`
  - `store/repos/ledger-removal-conflict.ts`
  - `components/ledger/ledger-retention-notice-copy.ts`
  - `src/renderer/src/runtime/runtime-ledger-client.ts`

  It protects the old ledger files that downgrades rely on. Issues rows are kept when a project is removed and need no guard in this run.

- **`src/main/fork-heimdall/**`.** Heimdall has its own, unrelated ledger. Import `ScopedSqliteDatabase`; never edit it.

## Always / Ask / Never

Back-link: [Key decisions & rationale](logic.md#key-decisions--rationale).

**Always**

- Keep `src/shared` and `src/cli` free of `src/main` imports.
- Publish both change signals after every committed mutation.
- Record activity for every mutation.
- Use design tokens and the `src/renderer/src/components/ui/` primitives, per `docs/STYLEGUIDE.md`.
- Route UI strings through the existing `translate(...)` helper and sync the localization catalogs.
- Keep files under about 400 lines, named after what they contain (AGENTS.md).

**Ask** (the implementer decides and notes it in the PR)

- How the label palette maps to tokens.
- The exact default shortcuts. They must pass `src/shared/keybindings-conflicts.test.ts` and avoid `Mod+J`, `Mod+Shift+J`, `Mod+N`, `Mod+Shift+N`, `Mod+Shift+I`, `Mod+Shift+K`, `Mod+B` and `Mod+E`.

**Never**

- Write to old ledger files.
- Add Windows or Linux branches.
- Add OS notifications or toasts for issue activity.
- Add tests for their own sake. Tests go only where they protect behavior.
- Paste mock code into the app.

## Cross-cutting

Back-links: [Data flow](logic.md#data-flow), [Scope & non-goals](logic.md#scope--non-goals).

**Mixed versions**

- The renderer probes `issues.v1` from `status.get` capabilities, cached per environment.
  - Present: the Issues UI.
  - Absent but `ledger.v1` present: a read-only adapter over `ledger.ui` `catalog` and `list` (existing `requestLedger`). Every edit control is disabled, and the SC-15 banner shows.
- The CLI preflight is described under CLI contract.
- Old clients ignore unknown `issuesChanged` events.

**Live delivery and refresh**

- Local windows subscribe to `window.api.issues.onChanged`. Paired environments use the client-event subscription, and `issuesChanged` must be in its allowlist.
- On an event or a reconnect replay, the slice refetches the open view's list, triage and summary when the event touches one of its project keys.
- Refetches are coalesced: at most one in flight per view, plus a trailing refetch if more events arrived.

**Remote.** Everything goes through RPC. Each remote host owns its own `issues.db`.

**Folder workspaces.** Key `folder:<id>`. No PR linking. Start work offers only an open session or an agent in the folder (`agent.launch` with `target: { kind: 'existing', worktree: 'id:folder:<id>' }`).

**Migration and rollback**

- Conversion only reads ledger files, and `ledger_conversions` makes it idempotent.
- A downgraded app ignores `issues.db` and uses its ledger files as before.
- A newer `issues.db` schema opens read-only, and mutations throw `unavailable`.

**Security.** Agents get full rights by decision, so `issues.*` has no attestation. Permission is `workspace`, as for the ledger.

**Observability.** Log the conversion summary and store-open failures with the existing main logger.

## Workflow details

Back-links: SC-6, SC-7 and SC-8 in [Behavior & scenarios](logic.md#behavior--scenarios).

**Start work (renderer)**

- The prompt is built from the issue: title, description, location and comments, followed by the line "When you open a PR, put <ID> in its title or branch name."
- New worktree: call `agent.launch` with `target: { kind: 'create-worktree', create: { repo, name: issueWorktreeName(id, title) } }`, `prompt: { text, delivery: 'submit' }` and the chosen `agent`.
  - Then call `issues.startWork` with the worktree from `AgentLaunchResult.worktreeId` and the session from `outcome`: `structured` gives `agentSessionId` and `terminalHandle`; `terminal` gives `terminalHandle` and `paneKey`.
- Existing session:
  - Structured: `agentSession.send`.
  - Terminal: `terminal.send` with `agentPrompt: true, requireAgentStatus: 'sendable'`.
  - Then `issues.startWork` with that session.
- Folder workspace: only the existing-session path, or `agent.launch` against `id:folder:<id>`.
- Pattern to follow: `startFixChecksAgent` in `src/renderer/src/lib/fix-checks-agent-launch.ts:113`.

**PR linking and closing (desktop main)**

- `src/main/ipc/github-pr-refresh-handlers.ts` registers an observer through `addPRRefreshOutcomeObserver`. On each `found` outcome it calls the runtime's `observeIssuePullRequest({ worktreeId, pr })`, implemented in `quirky-runtime-issues.ts` and delegating to `pr-issue-linking.ts`.
- The linker resolves the worktree's project key and prefix, then gathers ids:
  - issues whose `linkedWork` contains that worktree (`via: 'started'`);
  - `findIssueIdsInText(pr.headRefName, prefix)` (`via: 'branch'`);
  - `findIssueIdsInText(pr.title, prefix)` (`via: 'title'`);
  - the PR body, fetched once per PR number when first seen and again when first seen merged (`via: 'body'`). Use the GitHub client the `github.pr*` RPC methods use, and add a narrow `prBody(repo, number)` helper beside it if none returns the body.
- It upserts a `pr` link on each issue, keyed by provider and number, with the latest state and checks.
- When the PR state is `merged`, it closes every linked issue whose `via` is `started`, `branch` or `title`, plus the ids `findClosingIssueIds(body, prefix)` returns.
  - Close means `update { status: 'done' }` by actor `{ kind: 'unknown-agent' }`, with the PR link as evidence.
  - Issues already `done` or `canceled` are skipped.
  - Body mentions without a closing word only link.
- Closed-without-merge PRs change no status.
- Limitation, to record in the PR: only PRs the desktop coordinator polls are seen (visible and active worktrees), and remote hosts are not covered.

**Stale.** Computed at query time. There is no scheduler.

## Screens mapping

Back-link: [Screens](logic.md#screens). Mock: `mock/mock.html`. Inventory: `mock/screens.md`.

| Screen                                            | Components (under `src/renderer/src/components/issues/` unless noted)                                                                                                                                                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issues page, list: default, empty, loading, error | `IssuesPage.tsx`, `IssuesViewsSidebar.tsx`, `IssuesToolbar.tsx`, `IssueList.tsx`, `IssueRow.tsx`, `IssueLiveMarker.tsx`                                                                                                                                           |
| Issues page, board                                | `IssueBoard.tsx`, using the custom pointer-drag pattern in `components/sidebar/use-workspace-kanban-card-pointer-drag.ts`                                                                                                                                         |
| Issue open in side pane: default, conflict        | `IssueSidePane.tsx`, `IssuePropertiesRail.tsx`, `IssueActivityFeed.tsx`, `IssueConflictPicker.tsx`. Markdown via `components/sidebar/CommentMarkdown.tsx`. Resizable split via the handle pattern in `components/activity/activity-thread-list-resize-handle.tsx` |
| Triage inbox: default, stale, empty               | `IssueTriageInbox.tsx`, `IssueTriageCard.tsx`, `IssueChangedByAgents.tsx`                                                                                                                                                                                         |
| Quick-create: default, similar                    | `IssueQuickCreateDialog.tsx` (shadcn `dialog`)                                                                                                                                                                                                                    |
| Start work: default, existing                     | `IssueStartWorkDialog.tsx`, `issue-start-work.ts`                                                                                                                                                                                                                 |
| Decisions: default, empty                         | `DecisionsView.tsx`, `DecisionDetail.tsx`                                                                                                                                                                                                                         |
| Right-sidebar Issues panel: default, empty        | `components/right-sidebar/IssuesPanel.tsx`, built from the compact variant of `IssueRow`                                                                                                                                                                          |

- Rows use the STYLEGUIDE list-row recipe (`docs/STYLEGUIDE.md:113-121`).
- Single-key triage actions (A, P, D, C) work only while the triage inbox has focus. Elsewhere there are only arrows, Enter, Escape and the two global shortcuts.
- "Open session" focuses the session's terminal or chat tab while it's still open. Otherwise it is disabled with the tooltip "Session ended".

## Testing strategy

Back-link: [Behavior & scenarios](logic.md#behavior--scenarios).

**Local gate.** Local vitest is blocked by `.claude/hooks/require-sandboxed-tests.mjs`, and the Docker sandbox refuses to run without a remote host. Tests are written in each task and run on PR CI. Each task's local gate is its per-project typecheck (AGENTS.md table) plus `pnpm run check:code-quality:changed`. UI tasks also run the localization verify scripts and `pnpm run check:max-lines-ratchet`.

**New tests**

- `src/shared/issues/issue-ids.test.ts`: the prefix table, ID format and parse, `findIssueIdsInText`, `findClosingIssueIds` (SC-8: body `fixes QRK-35, see QRK-12` → closing `[QRK-35]`), and `issueWorktreeName`.
- `src/shared/issues/issue-similarity.test.ts`: the CONTRACT pairs above.
- `src/main/issues/issues-service.test.ts`:
  - create, duplicates and regression (SC-1, SC-2);
  - status defaults by actor;
  - `duplicate_of` cancels;
  - claim exclusivity and blocked exclusion (SC-5);
  - triage, stale and changedByAgents (SC-9, SC-10);
  - undo conflict;
  - prefix uniqueness and rename aliases;
  - project-key remap;
  - `startWork` (SC-6).
- `src/main/issues/ledger-conversion.test.ts`: SC-12 and SC-13 mappings, idempotency, a bad file skipped while the others convert, ledger files byte-identical afterwards, alias collisions.
- `src/main/issues/ledger-translation.test.ts`: SC-14, the list state mapping, decision filing, unsupported ops.
- `src/main/issues/pr-issue-linking.test.ts`: the SC-8 table.
- Renderer: one focused test for event-driven refresh coalescing, and one for the old-host read-only adapter. No layout snapshot tests.

**Existing checks that must stay green**

- `public-method-coverage.test.ts`
- `handler-group-manifest.test.ts`
- the keybinding tests
- `verify:rpc-params-catalog`
- `verify:bundled-skill-guides`
- `verify:skill-bundle-manifest`
- the localization verifies

Tests of the removed ledger UI are deleted along with it.

## Non-goals

Back-link: [Scope & non-goals](logic.md#scope--non-goals).

- Mobile screens and the mobile RPC allowlist (delivery step 4). `issues.*` is classified, but not added to `MOBILE_RPC_METHOD_ROUTES`.
- Removing `src/main/ledger/**`, the `ledger.*` RPC methods or the ledger CLI (step 5).
- Public method specs and a public event topic for issues.
- A headless PR poller, and PR linking on remote hosts.
- Deep links for sessions.

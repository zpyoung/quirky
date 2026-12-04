# Workstream dashboard row: tech spec

**Status:** Reviewed (2026-12-03) · Logic spec: [logic.md](logic.md) · Mock: [mock/mock.html](mock/mock.html)

Paths below are repo-relative. `FW` = `src/renderer/src/components/fork-workstreams`, `RWS` = `src/renderer/src/fork-workstreams`, `SWS` = `src/shared/fork-workstreams`, `MWS` = `src/main/fork-workstreams`, `MOB` = `mobile/src/fork-workstreams`.

## Architecture

Four layers change. Back-links: [Conceptual model](logic.md#conceptual-model), [Data flow](logic.md#data-flow).

1. **Shared record + contract (SWS).**
   - The `Workstream` record gains three additive fields:
     - the summary versions;
     - a seen marker;
     - the time of the latest orchestrator report.
   - The schema fills defaults on read, so `schemaVersion` stays `1`. That matters because `WorkstreamStore.readRecord` quarantines anything that fails `workstreamSchema.safeParse`.
   - Two new RPC methods are added, plus a new capability flag `workstream-liaison-summary.v1`.
   - A pure helper computes the stamp state and the changed parts. Desktop and mobile both use it.
2. **Main (MWS + RPC registration).**
   - `WorkstreamService` gains `summarySet`, which only the liaison may call (it mirrors `directive`), and `summaryMarkSeen`, which only user transport may call (guarded at RPC registration with `assertUserTransport`, like `ruleAdd`).
   - `report` and `milestone` stamp `lastOrchestratorReportAt`.
   - Writes go through `WorkstreamRecordBook.mutate`, so they're serialized per workstream and broadcast on the existing `workstreams:changed` channel and remote notify path. Nothing new is needed for sync.
3. **CLI + preamble.**
   - New command: `quirky workstream summary set`.
   - The liaison preamble tells the liaison when to call it.
4. **Renderer (FW, RWS, tab bar)** and **mobile (MOB)**.
   - The dashboard view gains a fixed tab switcher, and its content is split into tab components.
   - Orchestrator and liaison session tabs are filtered out of the home workspace's tab bar. Their unified `Tab` records stay, because `ChatSession` needs them.
   - The sidebar row and its signal change.
   - Mobile gets a segmented control and a summary.

Libraries in play: zod (schemas), Zustand (`useAppStore` slices), Radix-based shadcn `Tabs` (`src/renderer/src/components/ui/tabs.tsx`), React Native + `MobileSegmentedControl`.

## Data models / schemas

Back-link: [The summary is written](logic.md#data-flow), [Key decisions](logic.md#key-decisions--rationale).

Pinned in `SWS/liaison-summary-types.ts` (new), re-exported from `SWS/workstream-types.ts`. The existing `WorkstreamSummary` type and `workstreamSummarySchema` (the list-entry projection, `SWS/workstream-rpc-contract.ts:115`) are unrelated. Never extend or rename them; every new symbol here is prefixed `LiaisonSummary`.

SCHEMA:

```
LiaisonSummaryReason = 'first-report' | 'report' | 'milestone' | 'asked'
LiaisonSummaryVersion = {
  version: number            // 1-based, strictly increasing per workstream
  whereThingsStand: string   // 1..600 chars, trimmed
  next: string               // 1..600 chars, trimmed
  risks: string              // 0..600 chars, trimmed; '' means none
  reason: LiaisonSummaryReason
  writtenAt: string          // ISO-8601, main-process clock
}
Workstream (additions, all optional on the type; schema defaults on read):
  liaisonSummaries?: LiaisonSummaryVersion[]     // oldest first; default []
  liaisonSummarySeenVersion?: number                      // 0 = nothing seen; default 0
  lastOrchestratorReportAt?: string | null         // default null
```

Zod is added in `SWS/liaison-summary-schema.ts` (new) and wired into `workstreamSchema` (`SWS/workstream-schema.ts:121`) with `.default([])`, `.default(0)` and `.default(null)`. Keep `z.looseObject`.

- `LIAISON_SUMMARY_VERSION_CAP = 50`. When a write would exceed the cap, the oldest versions are dropped. `version` numbers keep counting up and are never reused.
- Field limit: `LIAISON_SUMMARY_PART_MAX = 600`.

RPC params and results go in `SWS/workstream-rpc-contract.ts`:

SCHEMA:

```
workstream.summarySet     params: { id: string, whereThingsStand: string, next: string, risks?: string,
                                    reason: 'report' | 'milestone' | 'asked' }
                          result: { workstream: Workstream, stored: boolean }   // stored=false when identical to latest
workstream.summaryMarkSeen params: { id: string, version: number }
                          result: { workstream: Workstream }
```

`first-report` is never sent by a caller. When `liaisonSummaries` is empty, the service rewrites `reason` to `first-report`.

Stamp helper, in `SWS/liaison-summary-stamp.ts` (new, pure, no imports beyond types):

CONTRACT:

```
type SummaryStamp = { kind: 'none' } | { kind: 'fresh', writtenAt: string }
                  | { kind: 'behind', writtenAt: string } | { kind: 'stale', writtenAt: string }
summaryStamp(input: { latest: LiaisonSummaryVersion | null, lastOrchestratorReportAt: string | null,
                      liaisonRunning: boolean }): SummaryStamp
// none: no versions; stale: !liaisonRunning (takes precedence); behind: report time > latest.writtenAt; else fresh
changedSummaryParts(versions: LiaisonSummaryVersion[], seenVersion: number):
  Array<'whereThingsStand' | 'next' | 'risks'>
// compares latest against the newest version <= seenVersion; [] when latest.version <= seenVersion;
// all non-empty parts when no version <= seenVersion exists
```

Renderer dashboard tab state is pinned in `RWS/workstreams-slice.ts`:

SCHEMA:

```
WorkstreamDashboardTab = 'dashboard' | 'liaison' | 'orchestrator'
slice field: workstreamDashboardTab: WorkstreamDashboardTab   // not persisted; default 'dashboard'
```

Row signal is pinned in `RWS/workstream-selectors.ts`:

SCHEMA:

```
WorkstreamRowSignal = { kind: 'needs-you', count: number } | { kind: 'liaison-down' }
                    | { kind: 'working' } | { kind: 'idle' }
```

## Contracts & interfaces

### Capability

Back-link: [Mixed versions](logic.md#key-decisions--rationale), SC-12.

- New file `SWS/liaison-summary-capability.ts`, exporting `WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY = 'workstream-liaison-summary.v1'`. Pattern: `SWS/liaison-capability.ts`.
- Add it to `RUNTIME_CAPABILITIES` (`src/shared/protocol-version.ts`, near :200). Pin it in `src/shared/protocol-version-published-capabilities.test.ts` (near :177).
- Renderer selector `selectWorkstreamLiaisonSummaryCapable(state, workstream)` sits next to `selectWorkstreamLiaisonCapable` (`RWS/workstream-selectors.ts:444`) and works the same way: the local host is always capable.
- Mobile helper `hostSupportsWorkstreamLiaisonSummary(caps)` sits next to `hostSupportsWorkstreamLiaison` (`MOB/use-workstreams.ts:107`).
- The CLI requires the capability for `summary set` through `requireWorkstreamsCapability` (`src/cli/fork-workstreams/handlers.ts:59-77`). Add a `summary: true` option there.

### Main service

Back-link: [Data flow](logic.md#data-flow), SC-3, SC-4, SC-6.

CONTRACT:

```
WorkstreamService.summarySet(id: string, input: SummarySetInput, caller: WorkstreamCaller)
  : Promise<{ workstream: Workstream, stored: boolean }>
  pre:  assertCallerIs(id, caller, 'liaison')  (same guard and argument order as service.directive, MWS/workstream-service.ts:467)
        workstream active (not archived); settings.liaisonEnabled === true
  post: when all three trimmed parts equal the latest version's -> no write, stored=false
        else append version (latest.version+1, or 1), reason 'first-report' when list was empty,
        drop oldest beyond LIAISON_SUMMARY_VERSION_CAP, stored=true; exactly one book.mutate() call
  errors: zod failure or a part over LIAISON_SUMMARY_PART_MAX -> new code 'summary_invalid', added to BOTH
          WORKSTREAM_ERROR_CODES (SWS/workstream-rpc-contract.ts:70) and STABLE_CODE_FOR_WORKSTREAM_ERROR
          (MWS/workstream-escalation-port.ts, stable code 'invalid_argument'); wrong caller / archived /
          liaison disabled reuse the codes service.directive already throws for those cases
WorkstreamService.summaryMarkSeen(id: string, input: { version: number })
  : Promise<{ workstream: Workstream }>
  pre:  workstream exists and is active. Caller authority is enforced only at RPC registration with
        assertUserTransport (as ruleAdd / setLiaisonEnabled do), so the service takes no caller.
  post: liaisonSummarySeenVersion = max(current, min(version, latest.version, or 0 when none)); never decreases;
        no write when unchanged
WorkstreamService.report (MWS/workstream-service.ts:442)
  post (added): lastOrchestratorReportAt = now on EVERY call, whatever branch report takes today.
        Today report writes via book.mutate only when no liaison listens, via recordMilestone (book.commit)
        on the milestone path, and not at all when a liaison listens and milestone !== true. Stamp the time
        inside the existing write on the first two paths, and add one book.mutate that only stamps the
        time on the third path.
WorkstreamService.milestone (:432)
  post (added): stamps lastOrchestratorReportAt inside its recordMilestone write.
```

RPC registration goes in `src/main/runtime/rpc/methods/fork-workstreams/workstreams.ts`:

- `workstream.summarySet` uses `callerOf` with an agent session. It's a liaison-only method, so add it to `WORKSTREAM_LIAISON_RPC_METHODS` (`SWS/workstream-rpc-contract.ts:18`). Membership in the liaison method lists already gates both methods server-side behind `workstream-liaison.v1`, and the existing allowlist test checks this. `workstream-liaison-summary.v1` is a client-side display gate only. Don't add a second server gate.
- `workstream.summaryMarkSeen` is registered like `workstream.decisionAnswer` (:464-472) but guarded with `assertUserTransport` (as `ruleAdd` is), not `resolveUserDecisionCaller`. Add it to `WORKSTREAM_LIAISON_MOBILE_RPC_METHODS` (:57) and to the mobile allowlist in `src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts:202-208`.
- Regenerate `src/shared/rpc-contract/rpc-params-catalog.generated.ts` with `pnpm run generate:rpc-params-catalog`.

Renderer mutation routing goes in `RWS/workstream-mutation-routing.ts`. Add `summaryMarkSeen` to `WorkstreamMutationShapes`, `RPC_METHOD_BY_MUTATION` and `LOCAL_MUTATION_CALLERS`. Add the matching bridge entries in `SWS/workstreams-bridge-contract.ts` and `src/preload/api/workstreams-bridge.ts:21-41`, so owning-host routing (FD1) carries it to remote hosts.

### CLI

Back-link: [The summary is written](logic.md#data-flow).

COMMAND:

```
quirky workstream summary set --id <workstream-id> --stand <text> --next <text> [--risks <text>] --reason report|milestone|asked
```

- `--id` matches `directive` (`src/cli/fork-workstreams/specs.ts:172`).
- Add a spec in `src/cli/fork-workstreams/specs.ts`, next to `directive`.
- Add a handler in `handlers.ts` (`WORKSTREAM_HANDLERS`, :237) that parses with the shared zod params, then runs `requireWorkstreamsCapability(context, { liaison: true, liaisonSummary: true })`, then calls `client.call('workstream.summarySet')`, then prints through a formatter in `format.ts`.
- Extend `requireWorkstreamsCapability` (`handlers.ts:59-77`) with `liaisonSummary?: boolean`. It checks `WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY` and throws the same error type and shape as its `liaison` branch, with a message naming the summary capability.
- Add the key `'workstream summary set'` to `src/cli/handler-group-manifest.ts:105-127`.

### Liaison preamble

Back-link: [The summary is written](logic.md#data-flow).

`buildLiaisonPreamble` (`SWS/liaison-preamble.ts`) gets new standing-instruction lines in its existing `Standing instructions:` block. They must say:

- After each orchestrator report or milestone, rewrite the summary with `quirky workstream summary set`, using `--reason report` or `--reason milestone`.
- When the user asks for an update or a correction, rewrite it with `--reason asked`.
- Keep each part to a few lines. Risks may be empty.
- Never put decisions in the summary. Decisions go through `decision pass`.

The `restart` and `reopen` modes keep the same lines.

### Renderer

Back-link: [Conceptual model](logic.md#conceptual-model), SC-1, SC-2, SC-9 to SC-14, [Screens](logic.md#screens).

- **Dashboard availability.** Change `selectWorkstreamHasDashboard` (`RWS/workstream-selectors.ts:477`) to require only an unarchived workstream on a liaison-capable host. Drop the `liaisonEnabled` condition (SC-10). Then:
  - `openWorkstreamHome` (`FW/workstream-home-navigation.ts:27`) and the header-row click open the dashboard for liaison-off workstreams too.
  - `WorkstreamDashboardRoute` in `src/renderer/src/app-shell/AppWorkspaceShell.tsx` (near :96) keeps its fallback only for an incapable host, archived workstream, or missing record. Remove the "liaison disabled → orchestrator" bounce.
- **Tab state.** In `RWS/workstreams-slice.ts` (the `WorkstreamsSlice` type, :36-66, and its implementation), add `workstreamDashboardTab`, add `setWorkstreamDashboardTab(tab)`, and change `openWorkstreamDashboard(id, tab = 'dashboard')` (:346) to set the tab. Every existing caller keeps passing no tab.
  - Callers: the sidebar row, the header row, `src/renderer/src/hooks/ipc-events/terminal-ui-routing-ipc-bridge.ts:153`, `WorkstreamPanel.tsx:196`, the breadcrumb, archive/new dialogs.
- **Switcher.**
  - New `FW/dashboard/DashboardTabSwitcher.tsx`: shadcn `Tabs` with `TabsList` variant `line`. Triggers are Dashboard, Liaison and Orchestrator. Orchestrator is right-aligned with `text-muted-foreground`, and gets a status dot (`--agent-failed` when stopped, `--agent-question` when restarting) only when the orchestrator state is restarting or stopped.
  - The Liaison label gets the suffix "· off" when the liaison is disabled, or "· not running" when it's stopped.
  - `WorkstreamDashboardPage.tsx` renders the header, the switcher, then one of three tab components. It is 256 lines today and the max-lines ratchet applies, so move content out rather than growing it.
- **Tab components (new files in `FW/dashboard/`):**
  - `DashboardOverviewTab.tsx` holds today's body:
    - the banner and escalations;
    - the status strip;
    - a new `LiaisonSummaryCard`;
    - Decisions, Progress, Team and Delivery;
    - a new `WorkstreamDocsCard`;
    - a new `DockedLiaisonComposer`.

    Escalation cards (`WorkstreamEscalationCards`) show when the liaison is disabled or stopped.

  - `WorkstreamSessionChat.tsx` generalizes `LiaisonChat` (`WorkstreamDashboardPage.tsx:33-90`) to take `sessionId` and `role: 'liaison' | 'orchestrator'`. It reuses `structuredAgentSessionTabId`, `structuredAgentSessionOwnerForTab` and `structuredAgentSessionTargetForHost`, and renders `ChatSession`.
    - For the liaison tab: when the liaison is disabled, render the off notice with Turn on (`runWorkstreamMutation(id, 'setLiaisonEnabled', {id, enabled: true})`). When it's stopped, render the transcript dimmed plus Restart (the same mutation `LiaisonDownBanner` uses).
    - For the orchestrator: the existing #789 composer hint behavior stays as it is.
  - `LiaisonSummaryCard.tsx` takes the record. It uses `summaryStamp` and `changedSummaryParts`, renders the three parts, the stamp text, a changed count with Mark seen (the `summaryMarkSeen` mutation with the latest version), and History (only when 2 or more versions exist).
    - Render nothing, and never call `summaryStamp`, when the host lacks `workstream-liaison-summary.v1` (SC-12b), because such a host never writes versions or `lastOrchestratorReportAt`. Also render nothing when the liaison is disabled (SC-10).
    - Render the empty line when there are no versions (SC-8).
  - `SummaryHistorySheet.tsx`: an existing `Sheet` listing versions newest first, with time, reason, and an inline word-level diff against the previous version. The diff algorithm is the implementer's choice, and a new dependency needs approval (see Ask).
  - `DockedLiaisonComposer.tsx`:
    - a single-line input that sends with `sendStructuredAgentSessionMessage` (`src/renderer/src/components/native-chat/structured-agent-session-message-sender.ts:107`) to the liaison session;
    - the liaison's latest assistant message, clamped to 2 lines, with "Open chat →", which calls `setWorkstreamDashboardTab('liaison')`;
    - Turn on in place of the input when disabled, and Restart liaison plus an Orchestrator link when stopped.

    Reading the latest message needs a small read hook over the structured session journal. Find the existing journal selector used inside `ChatSession` and reuse it; don't mount a second `ChatSession`.

  - `WorkstreamDocsCard.tsx` takes the brief.md, plan.md and log.md links. First extract `openDoc` and the `CONTEXT_DOCS` list from `FW/WorkstreamPanel.tsx` (:35, ~:106) into `FW/workstream-context-docs.ts` (new), and have WorkstreamPanel import them.
- **Header.** In `FW/dashboard/DashboardHeader.tsx`, remove the "Open orchestrator" button (the switcher replaces it). Add **Open folder**, which calls `focusWorkstreamHome(home)` with the host from `selectWorkstreamHomeHostId` (`FW/workstream-home-navigation.ts:12`) (SC-14). `onOpenOrchestrator` callers switch to `setWorkstreamDashboardTab('orchestrator')`, and so does TeamCard's Open (`FW/dashboard/TeamCard.tsx`, testid `team-orchestrator`).
- **Hiding session tabs.** New `RWS/workstream-session-tabs.ts` exports `selectWorkstreamSessionIds(state): ReadonlySet<string>`, the union of `orchestrator.agentSessionId` and `liaison.agentSessionId` across workstreams on liaison-capable hosts. It is memoized on the workstreams map. Filter tabs whose `contentType === 'agent-session'` and whose `entityId` is in that set out of:
  - `agentSessionItems` and `tabBarOrder` in `src/renderer/src/components/tab-group/useTabGroupItemProjections.ts` (~:119);
  - `agentSessionMap` and `agentSessionTabIds` in `src/renderer/src/components/tab-bar/use-tab-bar-item-projection.ts` (:62-99).

  When the home group's active tab is a hidden one, the group shows its next visible tab, or its empty state. Never show a hidden tab's content in the workspace.

  `sweepSupersededOrchestratorTabs` (`RWS/workstream-orchestrator-tabs.ts`) must keep working on the hidden records. Keep its tests green.

  On an incapable host, don't hide anything (SC-12a).

- **Sidebar.**
  - In `FW/workstream-sidebar-rows.tsx`, rename `WorkstreamOrchestratorRow` to `WorkstreamDashboardRow({signal, label, onSelect})`, keeping testid `ws-orchestrator-row` → `ws-dashboard-row`.
    - Label: the i18n key `components.fork-workstreams.sidebar.dashboard`, a new key in all six locale files under `FW/locales-sidebar/`. Hosts without the liaison keep `...sidebar.orchestrator`.
  - New selector `selectWorkstreamRowSignal(state, workstream): WorkstreamRowSignal`, in this priority order:
    1. needs-you = `selectWorkstreamRollup(...).needsYou + selectWaitingDecisionCount(...)`, when greater than 0;
    2. liaison-down = `settings.liaisonEnabled && selectLiaisonState === 'stopped'`;
    3. working = rollup.working > 0, or the orchestrator's or liaison's session phase is working;
    4. idle.

    Rendering: a `Badge` with `--agent-question` for the count, an `--agent-failed` dot for liaison-down, `AgentWorkingSpinner` for working, nothing for idle.

  - In `FW/WorkstreamsSidebarSection.tsx`, on capable hosts the row's `onSelect` and the header's `onSelect` both call `openWorkstreamHome`. On incapable hosts the row keeps `openWorkstreamOrchestrator` and the orchestrator label.
- **Breadcrumb.** In `FW/WorkstreamBreadcrumb.tsx`, delete the home-workspace "Orchestrator" branch (~:103-144) and the tab subscriptions it uses. The member-workspace chip stays.

### Mobile

Back-link: [Quirky Mobile in logic](logic.md#behavior--scenarios) SC-4, SC-13.

- **`MOB/use-workstreams.ts`.**
  - `WorkstreamEntry` gains:
    - `liaisonSummaries`, `liaisonSummarySeenVersion`, `lastOrchestratorReportAt`;
    - `orchestratorSessionId` (`record.orchestrator.agentSessionId`);
    - `liaisonSummaryCapable`.

    `readEntries` copies them from the `workstream.get` record.

  - `opensLiaisonDashboard(entry)` becomes `liaisonCapable` only (SC-10 parity).
  - Add the `markWorkstreamSummarySeen(client, {id, version})` operation with `defineRpcOperation`, using the same pattern as `answerWorkstreamDecision`.
- **`MOB/WorkstreamDashboardScreen.tsx`** (616 lines, ratchet applies, so new UI goes in new files):
  - the `MobileSegmentedControl` (Dashboard, Liaison, Orchestrator);
  - the Dashboard segment: a new `MOB/LiaisonSummaryCard.tsx`, then `StatusSummary`, then `DecisionCards`, then a compact Ask-the-liaison composer;
  - the Liaison segment: the existing `LiaisonChat`;
  - the Orchestrator segment: `LiaisonChat`, generalized to take any session id with a distinct `tabId` prefix, rendering the orchestrator session with the hint "Message the orchestrator directly… (the liaison sees this)".

  The existing notices (unsupported desktop, liaison off, liaison starting) keep their wording and render in the Dashboard segment. The keyboard-collapse behavior keeps working inside the Dashboard segment.

- **Segmented control.** In `mobile/src/components/MobileSegmentedControl.tsx`, add an optional `muted?: boolean` to `MobileSegment`. It renders the label with the muted text token and is still selectable.
- **Member strip.** In `MOB/WorkstreamMemberStrip.tsx`, remove the `toChip(summary.home, …, true)` orchestrator chip (~:133) and the now-dead orchestrator branch (~:160).
- Notification routing (`mobile/src/notifications/notification-routing.ts:55-58`) is unchanged. It already lands on the workstream screen, and the screen defaults to the Dashboard segment.

## DO-NOT-CHANGE fences

Back-link: [Scope & non-goals](logic.md#scope--non-goals).

- **Decision ledger behavior.** `MWS/workstream-decisions.ts`, `workstream-decision-*.ts`, the floor, batching and rules. Why: logic non-goal "Changing the decision ledger…". Only where the ledger renders moves.
- **Worker rows.** `WorkstreamMemberRow` and `buildWorkstreamMemberRows` in `FW/workstream-sidebar-rows.tsx`. Why: logic non-goal "worker rows".
- **`schemaVersion: z.literal(1)`** in `SWS/workstream-schema.ts:123`. Why: older clients and stores parse records strictly on this literal. New fields must be additive with defaults.
- **The orchestrator↔liaison protocol and the signal/wake path.** `MWS/workstream-liaison-lifecycle.ts` signal kinds and `supervisor-registration.ts` mailbox. Why: liaison spec ownership. `report` only gains a timestamp write.
- **User-transport provenance rules.** `src/main/runtime/rpc/user-transport-provenance.ts`. Why: security boundary from R1A. `summaryMarkSeen` uses it; it doesn't change it.
- **Unified `Tab` records for orchestrator/liaison sessions.** Don't stop creating or syncing them (`src/renderer/src/runtime/web-session-tabs-sync/terminal-surfaces.ts`). Why: `ChatSession` needs a real tab (`useNativeChatTabOwnerWorktreeId(tabId)`). Hide them only at the tab-bar projection.

## Always / Ask / Never

Back-link: [Key decisions & rationale](logic.md#key-decisions--rationale), [Screens](logic.md#screens).

**Always**

- Make every new record field optional on the TS type with a schema default, and read it defensively. An absent field means an old host.
- Route renderer mutations through `runWorkstreamMutation` and `dispatchWorkstreamMutation`, so remote workstreams hit their owning host.
- Add new i18n keys to all six locales in the relevant `FW/locales-*` folder.
- Use STYLEGUIDE tokens: status hues only for agent state, each with a glyph or label; badges `rounded-full text-3xs`.
- Put new renderer and mobile UI in new files. Don't grow files already near the max-lines ratchet.
- Cite the mock screen each UI task implements, and meet its Screens acceptance items.

**Ask**

- Adding any npm dependency (for example a diff library for the history sheet).
- Any change to a DO-NOT-CHANGE fence.
- Any departure from the signed-off mock (note it in the PR).

**Never**

- Persist `workstreamDashboardTab` or summary seen state locally; the seen marker lives on the record.
- Let the liaison's summary write touch todos, decisions or members.
- Send user input to a different agent than the one shown (no fallback routing when the liaison is down).
- Add Windows or Linux branches.
- Run the full vitest suite or `pnpm typecheck` locally (AGENTS.md).

## Cross-cutting

Back-link: [Key decisions & rationale](logic.md#key-decisions--rationale), SC-12.

- **Mixed versions** (SC-12):
  - An old host has no `workstream-liaison-summary.v1`, so there's no summary card, and `summarySet` is never called because the CLI capability check fails cleanly.
  - On an old client, the new fields pass through `z.looseObject` and are ignored.
  - A host without `workstream-liaison.v1` keeps today's orchestrator row and route.
- **Remote:** the seen marker and summary travel with the record, the mutation goes through owning-host routing, and the change broadcast reaches remote clients through `notifyRemoteClients`.
- **Mobile:** the summary and seen marker arrive with the existing 15s `workstream.get` poll. Mark-seen is user-only and needs the allowlist entry. Without it an old host answers `forbidden`, which is treated as unsupported.
- **Folder workspaces:** the home is a folder workspace. Open folder uses `focusWorkstreamHome` and makes no git assumption.
- **Security:** only the liaison caller can write the summary, and only user transport can mark it seen. The summary text is displayed as plain text, never as HTML.
- **Migration/rollback:** additive fields only. Rolling back leaves extra fields that the looser schema ignores.

## Testing strategy

Back-link: [Behavior & scenarios](logic.md#behavior--scenarios).

Run one file at a time locally, after `pnpm run build:packages`:

COMMAND:

```
QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>
```

Mobile tests run with `pnpm --dir mobile exec vitest run <file>`.

The acceptance bar for each file:

- `SWS/liaison-summary-stamp.test.ts` (new): every stamp branch, including the precedence of stale over behind, and `changedSummaryParts` with seen=0, seen at latest, seen at an older version, and a cap-dropped seen version.
- `SWS/workstream-schema.test.ts`: a record without the new fields parses with the defaults, and `schemaVersion` stays 1.
- `MWS/workstream-service.test.ts`:
  - `summarySet` from the liaison appends, a second identical call returns stored=false, a first write gets reason `first-report`, the cap drops the oldest, and a non-liaison caller is refused;
  - `summaryMarkSeen` never decreases;
  - `report` stamps `lastOrchestratorReportAt` with the liaison stopped and with it running.
- `src/main/runtime/rpc/methods/fork-workstreams/workstreams.test.ts`: the caller matrix for both methods. Mobile paired-device can mark seen; a CLI agent can't mark seen; the user can't call `summarySet`.
- `src/main/runtime/mobile-rpc-allowlist.test.ts` and `src/shared/protocol-version-published-capabilities.test.ts`: the new entries are present.
- `src/cli/fork-workstreams/handlers.test.ts` and `src/cli/handler-group-manifest.test.ts`: `summary set` routes, parses and requires the capability.
- `SWS/liaison-preamble.test.ts`: the summary instruction appears in all three modes.
- `RWS/workstream-selectors.test.ts`:
  - `selectWorkstreamRowSignal` priority, one case per signal;
  - `selectWorkstreamHasDashboard` is true with the liaison off on a capable host and false on an incapable one.
- `RWS/workstreams-slice.test.ts`: `openWorkstreamDashboard(id)` resets the tab to dashboard, and `(id, 'orchestrator')` sets it.
- `RWS/workstream-session-tabs.test.ts` (new), plus the existing tab-bar projection tests: workstream session tabs are excluded from the home tab bar, unrelated agent-session tabs aren't, and nothing is hidden on an incapable host.
- `FW/dashboard/WorkstreamDashboardPage.test.tsx`: update for the switcher. Cover:
  - the default tab;
  - the liaison tab renders the liaison chat;
  - TeamCard Open switches to the orchestrator tab;
  - liaison off shows Turn on and escalation cards;
  - liaison down shows Restart and the red stamp.
- `FW/dashboard/LiaisonSummaryCard.test.tsx` (new): stamp text per state, change count and Mark seen calling the mutation, History hidden below 2 versions, hidden when liaison disabled or the host lacks the capability.
- `FW/WorkstreamsSidebarSection.test.tsx`: update the row tests (dashboard label and click opens the dashboard on capable hosts; orchestrator label and old behavior on incapable).
- `FW/WorkstreamBreadcrumb.test.tsx`: the home branch is gone and the member chip is unchanged.
- `MOB/WorkstreamDashboardScreen.test.tsx`: the segments switch; the Dashboard segment shows the summary and decision cards; the orchestrator segment renders a session chat; liaison off still opens the screen.
- Typecheck each touched project serially: `pnpm typecheck:node`, `pnpm typecheck:web`, `pnpm typecheck:cli`, `pnpm --dir mobile typecheck`.
- Lint gates for changed files: `pnpm run check:code-quality:changed`, `pnpm run lint:design-system`, and the localization verifies.

## Non-goals

- Any change to how decisions, batches, the floor or rules behave.
- A cross-workstream overview.
- Persisting the selected dashboard tab across restarts.
- Hiding agent-session tabs other than a workstream's orchestrator and liaison.
- A read-only mode for the orchestrator transcript; it keeps its #789 composer.

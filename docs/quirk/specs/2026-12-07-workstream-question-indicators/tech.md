# Workstream question indicators: tech spec

A question from a workstream's orchestrator or liaison has to show up wherever the workstream does: the sidebar header, the dashboard row, the dashboard tabs, and the phone. Today only worker asks and some decisions show.

## Gaps this closes

| Question source                                                     | Header `?N` | Dashboard row | Phone list |
| ------------------------------------------------------------------- | ----------- | ------------- | ---------- |
| Orchestrator or liaison asks in its own chat                        | missing     | missing       | missing    |
| Escalation with the liaison off (ask sits on the orchestrator pane) | missing     | missing       | counted    |
| Decision waiting on you                                             | missing     | counted       | missing    |

Desktop also counts retired decisions and batched decisions the liaison hasn't sent yet. The phone's `isWaitingOnYou` excludes both, and the phone's rule wins.

## Shared rule: `src/shared/fork-workstreams/workstream-questions.ts`

```ts
export type WorkstreamQuestionCounts = {
  decisions: number // decisions waiting on you
  liaison: number // open non-decision asks on the liaison pane, plus 1 while the liaison chat is blocked on you
  orchestrator: number // open non-decision, non-escalation asks on the orchestrator pane, plus 1 while that chat is blocked on you
  escalations: number // open escalation asks on the orchestrator pane
}

export type WorkstreamOpenAsk = { askId: string; paneKey: string | null; escalation: boolean }

export function isDecisionWaitingOnYou(decision: Decision): boolean
export function countWorkstreamQuestions(
  workstream: Pick<Workstream, 'orchestrator' | 'liaison' | 'decisions'>,
  openAsks: readonly WorkstreamOpenAsk[],
  blockedSessions?: { liaison: boolean; orchestrator: boolean }
): WorkstreamQuestionCounts
export function workstreamQuestionTotal(
  rollupNeedsYou: number,
  counts: WorkstreamQuestionCounts
): number
export function workstreamSessionAsking(counts: WorkstreamQuestionCounts): {
  liaison: boolean
  orchestrator: boolean
}
```

- `isDecisionWaitingOnYou`: `state === 'waiting-on-you' && !retired && (batchId === null || sentAt !== null)`.
- A pane key is `structuredAgentSessionPaneKey(structuredAgentSessionTabId(id), id)` for `orchestrator.agentSessionId` or `liaison?.agentSessionId`. A null session id matches no ask.
- A **decision ask** is any open ask whose `askId` equals some decision's `askId`, whatever the decision's state. It never counts as a liaison or orchestrator question, because the Decisions card already shows it.
- `openAsks` holds only open asks. Callers drop terminal statuses.
- A native chat's own prompts (AskUserQuestion, a permission prompt, plan approval) never reach the ask registry. They live in the session journal, and the session's agent-status row reads `blocked` while one is pending. `blockedSessions` carries that signal per home session, and each blocked session adds 1 to its count. Callers derive it from the session's agent-status row: a phase of `needs-you` (renderer `computeMemberSessions`, main `rollupPhaseOfAgentStatus`) on that session's pane key.
- `workstreamQuestionTotal = rollupNeedsYou + decisions + liaison + orchestrator`. `escalations` is left out because the server rollup's `needsYou` already counts each escalated worker. On desktop, `escalation` is always false, so escalation asks land in `orchestrator` and the renderer rollup never counts them. Either way, each question counts once.
- `workstreamSessionAsking`: `liaison > 0` and `orchestrator + escalations > 0`. A dot means "something to answer in this chat".

## Server rollup (phone parity)

- `WorkstreamRollup` gains `questions?: WorkstreamQuestionCounts`, and `workstreamRollupSchema` accepts it as optional. Old phones parse it with `z.object`, which drops unknown keys, so they keep today's numbers.
- `createWorkstreamRollupPort` takes a new dep, `readOpenAsks(): readonly { askId: string; paneKey: string | null; requestId: string }[]`. That dep returns the ask registry's open asks. Each ask has `escalation = parseEscalationRequestId(requestId) !== null`. `blockedSessions` comes from the agent rows the port already reads, matched by the liaison and orchestrator pane keys with phase `needs-you`. The port sets `questions` from `countWorkstreamQuestions(workstream, …)` and leaves `needsYou`, `working` and `done` exactly as they are today.
- The phone already polls `workstream.list`, so it needs no new push.

## Desktop renderer

- `selectWorkstreamQuestions(state, workstreamId)` builds `openAsks` from `pendingAsksByPaneKey` for the two home panes (non-terminal status, `escalation: false`). It derives `blockedSessions` from the home sessions' phases, the same way `homeSessionIsWorking` reads them. It returns a stable object while the counts hold.
- `selectWaitingDecisionCount` uses `isDecisionWaitingOnYou`.
- The header row's `?N` and its dot both use `workstreamQuestionTotal(rollup.needsYou, counts)`, so a collapsed group still shows the count. Working and done badges don't change.
- `selectWorkstreamRowSignal`'s needs-you count is the same total.
- `DashboardTabSwitcher` takes `liaisonAsking` and `orchestratorAsking`, and shows a question dot (`bg-agent-question`, with sr-only text "has a question") on a tab when its flag is true. On Orchestrator, the stopped or restarting dot wins over the question dot. This change reverses #794's rule that the orchestrator tab shows a dot only while it is stopped or restarting.

## Phone

- `MobileSegment` gains `attention?: boolean`, which draws a small `colors.statusAmber` dot after the label and adds ", has a question" to its accessibility label.
- When `summary.rollup.questions` is present, the list's "N needs you", `phaseOfRollup` and the dashboard's `needsYouCount` use `workstreamQuestionTotal`. The Liaison and Orchestrator segments use `workstreamSessionAsking`. When it is absent (an older host), behavior stays as it is today: the rollup only on the list, and rollup plus waiting decisions on the dashboard. Both paths use `isDecisionWaitingOnYou`.

## Out of scope

- A native chat's `quirky ask` registers with no pane key and no session id, so it can't be attributed to the orchestrator or the liaison. It already shows in the global ask stack and the titlebar count.

Opening the asking tab on click, the dock badge, and native notifications.

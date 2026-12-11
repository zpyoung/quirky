// Why: Pi settles its own turn while pi-subagents children keep running, so the
// generated extension holds the pane's completion until every child it saw start is gone.

import type { PiAgentKind } from '../../shared/pi-agent-kind'
import { HOOK_REQUEST_MAX_BYTES } from '../../shared/agent-hook-listener/request-body'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../shared/agent-status-types'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH
} from '../../shared/agent-status-field-normalization'

// Module scope: post() reads the roster when a body is built, so a coalesced or
// retried post always carries the children live at delivery.
export function getPiSubagentSnapshotSourceLines(): string[] {
  return [
    'type SubagentDetail = { agentType?: string; description?: string; startedAt: number; workflow?: boolean; parent?: string; registration?: object }',
    'type SubagentRoster = { active: Set<string>; exited?: Set<string>; details?: Map<string, SubagentDetail>; waiting: boolean; ownsPane?: boolean; runGeneration?: number; endedRunGeneration?: number; completionPostedGeneration?: number; piTurnId?: string; piAssistantMessage?: unknown; piReplyFinish?: { turn_completed_at?: number; pi_stop_reason?: "aborted" }; parked?: Map<string, Map<string, SubagentDetail>>; onEvent?: (event: unknown, forcedStatus?: string) => void; listener?: (event: unknown) => void; onRunnerExit?: (event: unknown) => void; runnerExitListener?: (event: unknown) => void; runnerExitCheck?: ReturnType<typeof setTimeout> | null; onRunnerExitSettled?: () => void; heldTurnRepostCheck?: ReturnType<typeof setTimeout> | null; lastChildEventAt?: number }',
    // Why: the host refuses an oversized body whole. Half its limit also keeps the roster under
    // the host's JSON structure-token limit; interpolated so it cannot drift from the host's.
    `const HOOK_BODY_BUDGET_BYTES = ${Math.floor(HOOK_REQUEST_MAX_BYTES / 2)}`,
    'const SUBAGENTS_FIELD_BYTES = Buffer.byteLength(\',"subagents":[]\')',
    'let subagentRoster: SubagentRoster | null = null',
    '',
    // Why: an exited runner is already gone, and a pi-subagents workflow run is the lead
    // coordinating children that post their own rows; both still hold the pane.
    'function isVisibleSubagent(roster: SubagentRoster, id: string): boolean {',
    '  return roster.active.has(id) && !roster.exited?.has(id) && roster.details?.get(id)?.workflow !== true',
    '}',
    '',
    // Match the host's bounded single-line previews before reserving body bytes.
    'function subagentPreview(value: string | undefined, maxLength: number): string | undefined {',
    "  if (typeof value !== 'string') return undefined",
    "  let preview = value.slice(0, maxLength * 8 + 64).trimStart().replace(/[\\r\\n\\u2028\\u2029]+/g, ' ').slice(0, maxLength)",
    '  if (preview.length < maxLength) preview = preview.trimEnd()',
    '  else if (/[\\ud800-\\udbff]$/.test(preview)) preview = preview.slice(0, -1)',
    '  return preview || undefined',
    '}',
    '',
    // Only the posted rows are fitted to the body; the active set keeps every child.
    'function subagentPayload(byteBudget: number): Record<string, unknown> {',
    '  if (!subagentRoster) return {}',
    '  const subagents: Record<string, unknown>[] = []',
    '  let bytes = SUBAGENTS_FIELD_BYTES',
    '  for (const id of subagentRoster.active) {',
    '    if (!isVisibleSubagent(subagentRoster, id)) continue',
    '    const detail = subagentRoster.details?.get(id)',
    `    const agentType = subagentPreview(detail?.agentType, ${AGENT_TYPE_MAX_LENGTH})`,
    `    const description = subagentPreview(detail?.description, ${AGENT_STATUS_TOOL_INPUT_MAX_LENGTH})`,
    "    const subagent = { id, state: 'working', startedAt: detail?.startedAt ?? 0, ...(agentType ? { agentType } : {}), ...(description ? { description } : {}) }",
    '    const rowBytes = Buffer.byteLength(JSON.stringify(subagent)) + (subagents.length > 0 ? 1 : 0)',
    // A row that doesn't fit is skipped, not a stop: a later, shorter row may still fit.
    '    if (bytes + rowBytes > byteBudget) continue',
    '    bytes += rowBytes',
    '    subagents.push(subagent)',
    '  }',
    '  return subagents.length > 0 ? { subagents } : {}',
    '}',
    ''
  ]
}

// The run state (children, the hold, the turn counters) has to outlive a registration: Pi hands
// each one a fresh `pi.events` and evaluates this module again on /reload, so only globalThis
// survives there. OMP and Prime keep one bus for the session.
export function getPiSubagentRosterSetupSourceLines(kind: PiAgentKind): string[] {
  return [
    '  const piEventBus = (pi as { events?: { __quirkyPiSubagents?: SubagentRoster; __quirkyPiSubagentsHeard?: boolean; __quirkyPiRunnerExitsHeard?: boolean; on?: (name: string, handler: (event: unknown) => void) => void } }).events',
    kind === 'pi'
      ? '  const runStateHome: { __quirkyPiSubagents?: SubagentRoster } | undefined = isOmpRuntime() ? piEventBus : (globalThis as { __quirkyPiSubagents?: SubagentRoster })'
      : '  const runStateHome: { __quirkyPiSubagents?: SubagentRoster } | undefined = piEventBus',
    // Why: a roster an older in-process build left on this bus is adopted, with the subscriptions it made.
    '  const busRoster = piEventBus?.__quirkyPiSubagents',
    '  const lifecycleState: SubagentRoster = busRoster ?? runStateHome?.__quirkyPiSubagents ?? { active: new Set<string>(), waiting: false }',
    '  if (runStateHome) runStateHome.__quirkyPiSubagents = lifecycleState',
    // Why: optional on the shared roster so one created by an older in-process build gains them on /reload.
    '  const subagentDetails = (lifecycleState.details ??= new Map<string, SubagentDetail>())',
    // Why: completion is a per-RUN fact. A sibling extension (the memory reminder is one) can
    // start the next run from inside its own agent_settled handler, so this extension sees that
    // run's agent_start BEFORE its own agent_settled for the run that just ended; a boolean
    // "already posted" latch would eat the newer run's completion.
    '  lifecycleState.runGeneration ??= 0',
    '  lifecycleState.endedRunGeneration ??= 0',
    '  lifecycleState.completionPostedGeneration ??= -1',
    // Why: an OMP task child runs this factory again on its own bus. Posts keep describing the
    // lead's children, and the child's own subagents must not settle the lead's pane.
    '  subagentRoster ??= lifecycleState',
    '  const ownsPaneRoster = subagentRoster === lifecycleState',
    // Tells the children this registration saw start from the ones a /reload handed it.
    '  const registration = {}',
    '  function resetSubagentRoster(): void {',
    '    clearRunnerExitCheck()',
    '    clearHeldTurnRepostCheck()',
    '    lifecycleState.active.clear()',
    '    lifecycleState.exited?.clear()',
    '    subagentDetails.clear()',
    '    lifecycleState.waiting = false',
    '  }',
    // Why: one subscription per bus object; Pi drops a replaced registration's own.
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__quirkyPiSubagentsHeard && !busRoster?.listener) {',
    '    piEventBus.__quirkyPiSubagentsHeard = true',
    "    piEventBus.on('task:subagent:lifecycle', (event: unknown) => lifecycleState.onEvent?.(event))",
    "    piEventBus.on('subagent:async-started', (event: unknown) => lifecycleState.onEvent?.(event, 'started'))",
    "    piEventBus.on('subagent:async-complete', (event: unknown) => lifecycleState.onEvent?.(event, 'completed'))",
    '  }',
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__quirkyPiRunnerExitsHeard && !busRoster?.runnerExitListener) {',
    '    piEventBus.__quirkyPiRunnerExitsHeard = true',
    "    piEventBus.on('subagent:process-terminal', (event: unknown) => lifecycleState.onRunnerExit?.(event))",
    '  }'
  ]
}

// Expects post() and postAgentEndOnce() from the handler scope; the latter prunes
// exited runners, then returns whether it settled the pane.
export function getPiSubagentRosterEventSourceLines(kind: PiAgentKind): string[] {
  return [
    // Why: a run that reports its own completion does so ~150ms after its runner exits;
    // the grace lets that path (and the wake turn it triggers) settle the pane first.
    '  const RUNNER_EXIT_GRACE_MS = 2000',
    // Re-post well inside the host freshness window, so live children never look silent.
    `  const HELD_TURN_REPOST_INTERVAL_MS = ${AGENT_STATUS_STALE_AFTER_MS / 3}`,
    // Stop restating a hold whose children report nothing for a day (pi-subagents' stale-run bound); host freshness then decays it.
    '  const HELD_TURN_MAX_QUIET_MS = 24 * 60 * 60 * 1000',
    '  function clearRunnerExitCheck(): void {',
    '    if (lifecycleState.runnerExitCheck != null) clearTimeout(lifecycleState.runnerExitCheck)',
    '    lifecycleState.runnerExitCheck = null',
    '  }',
    '  function clearHeldTurnRepostCheck(): void {',
    '    if (lifecycleState.heldTurnRepostCheck != null) clearTimeout(lifecycleState.heldTurnRepostCheck)',
    '    lifecycleState.heldTurnRepostCheck = null',
    '  }',
    // A child-held turn posts nothing of its own, so keep restating it with the live roster.
    '  function syncHeldTurnRepostCheck(): void {',
    '    if (!isHeldByChildren()) {',
    '      clearHeldTurnRepostCheck()',
    '      return',
    '    }',
    '    if (lifecycleState.heldTurnRepostCheck != null) return',
    '    lifecycleState.heldTurnRepostCheck = setTimeout(() => {',
    '      lifecycleState.heldTurnRepostCheck = null',
    '      if (Date.now() - (lifecycleState.lastChildEventAt ??= Date.now()) >= HELD_TURN_MAX_QUIET_MS) return',
    '      if (lifecycleState.waiting) postSubagentsUpdate()',
    '      syncHeldTurnRepostCheck()',
    '    }, HELD_TURN_REPOST_INTERVAL_MS)',
    "    if (typeof lifecycleState.heldTurnRepostCheck.unref === 'function') lifecycleState.heldTurnRepostCheck.unref()",
    '  }',
    '  function forgetSubagent(id: string): void {',
    '    lifecycleState.active.delete(id)',
    '    lifecycleState.exited?.delete(id)',
    '    subagentDetails.delete(id)',
    '    syncHeldTurnRepostCheck()',
    '  }',
    // Why: a child can end with no lead event to carry it; a queued post already reads the new roster.
    '  function postSubagentsUpdate(): void {',
    "    if (!hasQueuedPost()) post('subagents_update')",
    '  }',
    // OMP lifecycle frames can invert or lose a terminal; its job list and child sessions know which children still run.
    '  function forgetFinishedOmpSubagents(ctx): boolean {',
    '    const live = new Set<unknown>()',
    '    try {',
    '      const running = ctx?.getAsyncJobSnapshot?.()?.running',
    '      if (!Array.isArray(running)) return false',
    // Older snapshots omit agentId, and workpool batch labels are not child ids.
    '      for (const job of running) {',
    "        if (job?.type !== 'task') continue",
    "        if (typeof job.agentId !== 'string') return false",
    '        live.add(job.agentId)',
    '      }',
    // Woken or resumed children run outside the root's jobs.
    '      const registry = pi.pi?.AgentRegistry?.global?.()',
    "      if (typeof registry?.get !== 'function') return false",
    '      for (const id of lifecycleState.active) {',
    '        const session = registry.get(id)?.session',
    '        if (session?.isStreaming === true || session?.hasPendingAsyncWork?.() === true) live.add(id)',
    '      }',
    '    } catch {',
    '      return false',
    '    }',
    '    let wasVisible = false',
    '    for (const id of lifecycleState.active) {',
    '      if (live.has(id)) continue',
    '      wasVisible ||= isVisibleSubagent(lifecycleState, id)',
    '      forgetSubagent(id)',
    '    }',
    '    return wasVisible',
    '  }',
    // OMP lifecycle frames can invert or lose a terminal; its job list and child sessions know which children still run.
    '  function forgetFinishedOmpSubagents(ctx): boolean {',
    '    const live = new Set<unknown>()',
    '    try {',
    '      const running = ctx?.getAsyncJobSnapshot?.()?.running',
    '      if (!Array.isArray(running)) return false',
    // Older snapshots omit agentId, and workpool batch labels are not child ids.
    '      for (const job of running) {',
    "        if (job?.type !== 'task') continue",
    "        if (typeof job.agentId !== 'string') return false",
    '        live.add(job.agentId)',
    '      }',
    // Woken or resumed children run outside the root's jobs.
    '      const registry = pi.pi?.AgentRegistry?.global?.()',
    "      if (typeof registry?.get !== 'function') return false",
    '      for (const id of lifecycleState.active) {',
    '        const session = registry.get(id)?.session',
    '        if (session?.isStreaming === true || session?.hasPendingAsyncWork?.() === true) live.add(id)',
    '      }',
    '    } catch {',
    '      return false',
    '    }',
    '    let wasVisible = false',
    '    for (const id of lifecycleState.active) {',
    '      if (live.has(id)) continue',
    '      wasVisible ||= isVisibleSubagent(lifecycleState, id)',
    '      forgetSubagent(id)',
    '    }',
    '    return wasVisible',
    '  }',
    "  const readLabel = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined",
    '  lifecycleState.onEvent = (event: unknown, forcedStatus?: string): void => {',
    "    if (!event || typeof event !== 'object') return",
    '    const record = event as { id?: unknown; runId?: unknown; agent?: unknown; description?: unknown; workflowKey?: unknown; mode?: unknown; parentWorkflowRunId?: unknown }',
    "    const id = typeof record.id === 'string' && record.id ? record.id : typeof record.runId === 'string' ? record.runId : ''",
    '    const status = forcedStatus ?? (event as { status?: unknown }).status',
    '    if (!id) return',
    '    if (isOmpRuntime() && !lifecycleState.ownsPane) return',
    '    lifecycleState.lastChildEventAt = Date.now()',
    "    if (status === 'started') {",
    '      lifecycleState.active.add(id)',
    // Why: pi-subagents redacts task prompts, so only the agent name, OMP's short label and a
    // workflow child's step key are shown. The key tells apart siblings that share an agent.
    "      if (!subagentDetails.has(id)) subagentDetails.set(id, { agentType: readLabel(record.agent), description: readLabel(record.description) ?? readLabel(record.workflowKey) ?? (isOmpRuntime() ? id : undefined), startedAt: Date.now(), workflow: record.mode === 'workflow', parent: readLabel(record.parentWorkflowRunId), registration })",
    '      syncHeldTurnRepostCheck()',
    ...(kind === 'pi' ? ['      let childHoldTurnId: string | undefined'] : []),
    // Why: Pi re-opens only a posted completion; an earlier child must leave the idle check intact.
    '      if (!isTurnInFlight() && (isOmpRuntime() || lifecycleState.runGeneration === 0 || lifecycleState.completionPostedGeneration === lifecycleState.runGeneration)) {',
    ...(kind === 'pi'
      ? [
          '        if (lifecycleState.piTurnId) lifecycleState.piTurnId = childHoldTurnId = crypto.randomUUID()'
        ]
      : []),
    '        lifecycleState.waiting = true',
    '        lifecycleState.completionPostedGeneration = -1',
    '      }',
    // Only pi-subagents async starts are known detached work; an OMP lifecycle start may be a child of the cancelled turn.
    ...(kind === 'pi'
      ? [
          "      post('agent_start', { ...(forcedStatus === 'started' ? { subagent_started: true } : {}), ...(childHoldTurnId ? piTurnFields(childHoldTurnId) : {}) })"
        ]
      : [
          "      post('agent_start', forcedStatus === 'started' ? { subagent_started: true } : {})"
        ]),
    '      return',
    '    }',
    "    if (status !== 'completed' && status !== 'failed' && status !== 'aborted') return",
    '    let wasVisible = isVisibleSubagent(lifecycleState, id)',
    '    forgetSubagent(id)',
    // Why: Pi drops the runner-exit events of runs started before a /reload, so a finished run
    // takes the children it launched back then with it.
    '    for (const [childId, detail] of subagentDetails) {',
    '      if (detail.parent !== id || detail.registration === registration) continue',
    '      wasVisible ||= isVisibleSubagent(lifecycleState, childId)',
    '      forgetSubagent(childId)',
    '    }',
    '    if (lifecycleState.waiting && postAgentEndOnce()) return',
    '    if (wasVisible) postSubagentsUpdate()',
    '  }',
    // Why: awaited workflow children never get subagent:async-complete; their runner
    // exiting is the only end signal pi-subagents publishes for them.
    '  lifecycleState.onRunnerExitSettled = (): void => {',
    '    if (lifecycleState.waiting) postAgentEndOnce()',
    '  }',
    '  lifecycleState.onRunnerExit = (event: unknown): void => {',
    "    const runId = event && typeof event === 'object' ? (event as { runId?: unknown }).runId : undefined",
    "    if (typeof runId !== 'string' || !lifecycleState.active.has(runId)) return",
    '    lifecycleState.lastChildEventAt = Date.now()',
    '    if (!lifecycleState.exited) lifecycleState.exited = new Set<string>()',
    '    const wasVisible = isVisibleSubagent(lifecycleState, runId)',
    '    lifecycleState.exited.add(runId)',
    '    if (wasVisible) postSubagentsUpdate()',
    '    if (!lifecycleState.waiting) return',
    '    clearRunnerExitCheck()',
    '    lifecycleState.runnerExitCheck = setTimeout(() => {',
    '      lifecycleState.runnerExitCheck = null',
    '      lifecycleState.onRunnerExitSettled?.()',
    '    }, RUNNER_EXIT_GRACE_MS)',
    "    if (typeof lifecycleState.runnerExitCheck.unref === 'function') lifecycleState.runnerExitCheck.unref()",
    '  }'
  ]
}

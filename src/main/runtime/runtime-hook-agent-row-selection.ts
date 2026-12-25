import {
  AGENT_STATUS_STALE_AFTER_MS,
  pickHostTurnEnd,
  pickParsedAgentStatusPayload,
  type AgentStatusIpcPayload,
  type ParsedAgentStatusPayload,
  type TurnEndDisposition
} from '../../shared/agent-status-types'
import type { AgentProviderSessionMetadata } from '../../shared/agent-session-resume'
import { terminalProseQuestion, type ProseQuestionRow } from '../../shared/agent-prose-question'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/codex-async-question-input'
import type { ProgramStatusFacet } from '../../shared/program-status/facet'
import type { RuntimeTerminalAgentStatus } from '../../shared/runtime-types'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from './runtime-worktree-status-projection'

/** One hook-server row projected into the shape the runtime's own readers consume. */
export type RuntimeAgentRowSnapshot = {
  paneKey: string
  worktreeId?: string
  tabId?: string
  connectionId: string | null
  payload: ParsedAgentStatusPayload
  stateStartedAt: number
  turnEndedAt?: number
  turnEndDisposition?: TurnEndDisposition
  updatedAt: number
  evidenceObservedAt?: number
  providerSession?: AgentProviderSessionMetadata
  programStatus?: ProgramStatusFacet
}

function isLiveObservation(row: AgentStatusIpcPayload): boolean {
  // A restored row cannot prove liveness (the turn may have ended while offline), and a
  // resume-identity row carries no status at all.
  return row.restoredUnconfirmed !== true && row.providerSessionOnly !== true
}

type HookRowJoin = {
  handles: Iterable<string>
  paneKeys: Iterable<string>
  hookRows: readonly AgentStatusIpcPayload[]
}

export type TerminalInputStatusRow = ProseQuestionRow &
  Partial<
    Pick<AgentStatusIpcPayload, 'agentType' | 'toolName' | 'interactivePrompt' | 'structuredHost'>
  >

/** What a live row says about typing into its terminal; `permission` while a dialog holds it. */
export function terminalInputStatus(
  row: TerminalInputStatusRow
): NonNullable<RuntimeTerminalAgentStatus['status']> {
  if (
    row.agentType === 'codex' &&
    row.state === 'waiting' &&
    row.toolName === CODEX_ASYNC_QUESTION_TOOL &&
    row.interactivePrompt !== undefined &&
    row.structuredHost === undefined
  ) {
    return 'working'
  }
  if (
    row.state === 'waiting' &&
    row.toolName === undefined &&
    row.interactivePrompt === undefined &&
    terminalProseQuestion(row) !== null
  ) {
    return 'idle'
  }
  return mapExplicitAgentStateToRuntimeTerminalStatus(row.state)
}

/** The freshest live hook row for a terminal, joined on any of its handles or pane keys. */
export function selectFreshExplicitAgentStatusRow(args: HookRowJoin): AgentStatusIpcPayload | null {
  const now = Date.now()
  const handles = new Set(args.handles)
  const paneKeys = new Set(args.paneKeys)
  let best: AgentStatusIpcPayload | null = null
  for (const row of args.hookRows) {
    if (!(row.terminalHandle && handles.has(row.terminalHandle)) && !paneKeys.has(row.paneKey)) {
      continue
    }
    if (!row.state || !isLiveObservation(row) || typeof row.receivedAt !== 'number') {
      continue
    }
    if (
      now - (row.evidenceObservedAt ?? row.receivedAt) > AGENT_STATUS_STALE_AFTER_MS &&
      terminalProseQuestion(row) === null
    ) {
      continue
    }
    if (
      !best ||
      row.receivedAt > best.receivedAt ||
      (row.receivedAt === best.receivedAt &&
        (terminalInputStatus(row) === 'permission' ||
          (row.state === 'waiting' && terminalInputStatus(best) !== 'permission')))
    ) {
      best = row
    }
  }
  return best
}

export type FreshExplicitAgentStatus = ReturnType<typeof selectFreshExplicitAgentStatus>

/** The freshest explicit state for a terminal, matched on its handle or its pane key.
 *  Codex's nonblocking questions keep the terminal open to messages. */
export function selectFreshExplicitAgentStatus(args: {
  handle: string
  paneKey: string | null
  hookRows: readonly AgentStatusIpcPayload[]
}): {
  status: NonNullable<RuntimeTerminalAgentStatus['status']>
  updatedAt: number
  stateStartedAt: number
} | null {
  const row = selectFreshExplicitAgentStatusRow({
    handles: [args.handle],
    paneKeys: args.paneKey ? [args.paneKey] : [],
    hookRows: args.hookRows
  })
  return row
    ? {
        status: terminalInputStatus(row),
        updatedAt: row.receivedAt,
        stateStartedAt: typeof row.stateStartedAt === 'number' ? row.stateStartedAt : row.receivedAt
      }
    : null
}

/** The pane's live row for the mobile projection: its own key first, then the terminal it is
 *  bound to, which is the only join left once a pane key has moved. */
export function selectFreshAgentRowForMobileTab(args: {
  paneKey: string
  terminalHandle: string | null
  hookRows: readonly AgentStatusIpcPayload[]
}): RuntimeAgentRowSnapshot | null {
  let match: AgentStatusIpcPayload | null = null
  const now = Date.now()
  for (const row of args.hookRows) {
    if (
      !isLiveObservation(row) ||
      (now - (row.evidenceObservedAt ?? row.receivedAt) > AGENT_STATUS_STALE_AFTER_MS &&
        terminalProseQuestion(row) === null)
    ) {
      continue
    }
    if (row.paneKey === args.paneKey) {
      if (!match || match.paneKey !== args.paneKey || row.receivedAt > match.receivedAt) {
        match = row
      }
      continue
    }
    if (
      match?.paneKey !== args.paneKey &&
      args.terminalHandle !== null &&
      row.terminalHandle === args.terminalHandle &&
      (!match || row.receivedAt > match.receivedAt)
    ) {
      match = row
    }
  }
  if (!match) {
    return null
  }
  return {
    paneKey: match.paneKey,
    connectionId: match.connectionId ?? null,
    ...(match.worktreeId ? { worktreeId: match.worktreeId } : {}),
    ...(match.tabId ? { tabId: match.tabId } : {}),
    payload: pickParsedAgentStatusPayload(match),
    stateStartedAt: match.stateStartedAt ?? match.receivedAt,
    ...pickHostTurnEnd(match),
    updatedAt: match.receivedAt,
    ...(match.providerSession ? { providerSession: match.providerSession } : {}),
    ...(match.programStatus ? { programStatus: match.programStatus } : {}),
    ...(match.evidenceObservedAt !== undefined
      ? { evidenceObservedAt: match.evidenceObservedAt }
      : {})
  }
}

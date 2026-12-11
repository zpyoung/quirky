import type { AgentStatusEntry } from '../../shared/agent-status-types'
import { isFreshNonDoneAgentStatus } from '../../shared/agent-status-freshness'
import { countWorkstreamQuestions } from '../../shared/fork-workstreams/workstream-questions'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import {
  rollupWorkstream,
  type RollupSessionPhase
} from '../../shared/fork-workstreams/workstream-rollup'
import type { Workstream, WorkstreamRollup } from '../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { parseEscalationRequestId } from './workstream-escalation'

/** One agent pane's status, already attributed to the workspace it runs in. */
export type RollupAgentRow = {
  paneKey: string
  /** A worktree id, a `worktree:` key, or a folder workspace's `folder:` key; null when unattributed. */
  workspaceId: string | null
  phase: RollupSessionPhase
}

export type WorkstreamRollupPortDeps = {
  readAgentRows(): readonly RollupAgentRow[]
  /** Worker session ids whose escalation is still waiting on the user. */
  openEscalationWorkerSessionIds(workstreamId: string): readonly string[]
  /** Asks in the ask registry that are still waiting on an answer. */
  readOpenAsks(): readonly {
    askId: string
    paneKey: string | null
    requestId: string
    callerSessionId?: string
    worktreeId?: string | null
  }[]
}

/** How the roll-up reads a hook row: fresh non-done work is working or waiting on the user. */
export function rollupPhaseOfAgentStatus(
  entry: Pick<
    AgentStatusEntry,
    | 'state'
    | 'updatedAt'
    | 'evidenceObservedAt'
    | 'mirroredEvidenceReceivedAt'
    | 'restoredUnconfirmed'
    | 'structuredHostOwned'
  >,
  now: number
): RollupSessionPhase {
  if (entry.state === 'done') {
    return 'done'
  }
  if (!isFreshNonDoneAgentStatus(entry, now)) {
    return 'idle'
  }
  return entry.state === 'working' ? 'working' : 'needs-you'
}

function canonicalWorkspaceId(value: string): string {
  const scope = parseWorkspaceKey(value)
  if (scope?.type === 'folder') {
    return `folder:${scope.folderWorkspaceId}`
  }
  return scope?.type === 'worktree' ? scope.worktreeId : value
}

function paneKeyOfSession(sessionId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
}

/**
 * Builds the server-side roll-up the workstream list and mobile read. It counts agent panes in
 * the members and none in the home, whose sessions belong to the orchestrator (the current one
 * or an earlier one). An open escalation counts once as needs-you whether or not its worker has
 * a status row.
 */
export function createWorkstreamRollupPort(
  deps: WorkstreamRollupPortDeps
): (workstream: Workstream) => WorkstreamRollup {
  return (workstream) => {
    const workspaces = new Set(
      [
        workstream.home.workspaceKey,
        ...workstream.members.map((member) => member.workspaceKey)
      ].map(canonicalWorkspaceId)
    )
    const homeWorkspace = canonicalWorkspaceId(workstream.home.workspaceKey)
    const orchestratorPane = workstream.orchestrator.agentSessionId
      ? paneKeyOfSession(workstream.orchestrator.agentSessionId)
      : null
    const liaisonPane = workstream.liaison?.agentSessionId
      ? paneKeyOfSession(workstream.liaison.agentSessionId)
      : null
    const blockedSessions = { liaison: false, orchestrator: false }
    const sessions = new Map<string, { sessionId: string; phase: RollupSessionPhase }>()
    for (const row of deps.readAgentRows()) {
      if (row.phase === 'needs-you') {
        blockedSessions.orchestrator ||= row.paneKey === orchestratorPane
        blockedSessions.liaison ||= row.paneKey === liaisonPane
      }
      if (
        row.workspaceId === null ||
        row.paneKey === orchestratorPane ||
        !workspaces.has(canonicalWorkspaceId(row.workspaceId))
      ) {
        continue
      }
      // earlier orchestrator sessions stay in the home folder after a restart and are not workers
      if (canonicalWorkspaceId(row.workspaceId) === homeWorkspace) {
        continue
      }
      sessions.set(row.paneKey, { sessionId: row.paneKey, phase: row.phase })
    }
    const escalated = new Set<string>()
    for (const workerSessionId of deps.openEscalationWorkerSessionIds(workstream.id)) {
      const paneKey = paneKeyOfSession(workerSessionId)
      escalated.add(paneKey)
      if (!sessions.has(paneKey)) {
        sessions.set(paneKey, { sessionId: paneKey, phase: 'needs-you' })
      }
    }
    const rollup = rollupWorkstream({
      memberSessions: [...sessions.values()],
      openEscalationSessionIds: escalated
    })
    const questions = countWorkstreamQuestions(
      workstream,
      deps.readOpenAsks().map((ask) => ({
        askId: ask.askId,
        paneKey: ask.paneKey,
        callerSessionId: ask.callerSessionId,
        worktreeId: ask.worktreeId,
        escalation: parseEscalationRequestId(ask.requestId) !== null
      })),
      blockedSessions
    )
    return { ...rollup, questions }
  }
}

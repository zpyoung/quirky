import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host'
import { isSameWorkspaceId, parseWorkspaceKey } from '../workspace-scope'
import type { Decision } from './workstream-decision-types'
import type { Workstream, WorkstreamQuestionCounts } from './workstream-types'

export type { WorkstreamQuestionCounts } from './workstream-types'

export type WorkstreamOpenAsk = {
  askId: string
  paneKey: string | null
  callerSessionId?: string
  worktreeId?: string | null
  escalation: boolean
}

/** Whether a decision is in front of the user: waiting, live, and (if batched) already sent. */
export function isDecisionWaitingOnYou(decision: Decision): boolean {
  return (
    decision.state === 'waiting-on-you' &&
    !decision.retired &&
    (decision.batchId === null || decision.sentAt !== null)
  )
}

function sessionPaneKey(sessionId: string | null | undefined): string | null {
  return sessionId
    ? structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
    : null
}

/**
 * Counts what the workstream's orchestrator, liaison and decisions have waiting on the user.
 * Callers pass only open asks. Asks that carry a decision count under `decisions`, never as
 * liaison or orchestrator questions. A native chat's own prompts never reach the ask registry,
 * so `blockedSessions` adds one question for each home session whose chat is blocked on the user.
 */
export function countWorkstreamQuestions(
  workstream: Pick<
    Workstream,
    'archivedAt' | 'ownerHostId' | 'home' | 'orchestrator' | 'liaison' | 'decisions'
  >,
  openAsks: readonly WorkstreamOpenAsk[],
  blockedSessions?: { liaison: boolean; orchestrator: boolean }
): WorkstreamQuestionCounts {
  const decisions = workstream.decisions ?? []
  const decisionAskIds = new Set<string>()
  for (const decision of decisions) {
    if (decision.askId) {
      decisionAskIds.add(decision.askId)
    }
  }
  const liaisonPane = sessionPaneKey(workstream.liaison?.agentSessionId)
  const orchestratorPane = sessionPaneKey(workstream.orchestrator.agentSessionId)
  // A native ask comes from this registry's execution host, not a peer that shares the session id.
  const homeKey = workstream.home.workspaceKey
  const homeScope = parseWorkspaceKey(homeKey)
  const ownsHome =
    workstream.archivedAt === null &&
    workstream.ownerHostId === LOCAL_EXECUTION_HOST_ID &&
    workstream.home.hostId === LOCAL_EXECUTION_HOST_ID

  const counts: WorkstreamQuestionCounts = {
    decisions: decisions.filter(isDecisionWaitingOnYou).length,
    liaison: 0,
    orchestrator: 0,
    escalations: 0
  }
  for (const ask of openAsks) {
    if (decisionAskIds.has(ask.askId)) {
      continue
    }
    if (ask.paneKey === null) {
      if (
        !ownsHome ||
        !ask.callerSessionId ||
        !(
          isSameWorkspaceId(ask.worktreeId, homeKey) ||
          (homeScope?.type === 'worktree' && ask.worktreeId === homeScope.worktreeId)
        )
      ) {
        continue
      }
      if (ask.callerSessionId === workstream.liaison?.agentSessionId) {
        counts.liaison += 1
      } else if (ask.callerSessionId === workstream.orchestrator.agentSessionId) {
        counts.orchestrator += 1
      }
    } else if (ask.paneKey === liaisonPane) {
      counts.liaison += 1
    } else if (ask.paneKey === orchestratorPane) {
      counts[ask.escalation ? 'escalations' : 'orchestrator'] += 1
    }
  }
  if (blockedSessions?.liaison && liaisonPane !== null) {
    counts.liaison += 1
  }
  if (blockedSessions?.orchestrator && orchestratorPane !== null) {
    counts.orchestrator += 1
  }
  return counts
}

/**
 * Total shown on a workstream. Escalations are excluded because the server rollup's `needsYou`
 * already counts each escalated worker; desktop passes escalation=false so they land in
 * `orchestrator` instead.
 */
export function workstreamQuestionTotal(
  rollupNeedsYou: number,
  counts: WorkstreamQuestionCounts
): number {
  return rollupNeedsYou + counts.decisions + counts.liaison + counts.orchestrator
}

/** Which of the workstream's own sessions is currently asking, for indicators on those sessions. */
export function workstreamSessionAsking(counts: WorkstreamQuestionCounts): {
  liaison: boolean
  orchestrator: boolean
} {
  return { liaison: counts.liaison > 0, orchestrator: counts.orchestrator + counts.escalations > 0 }
}

import { isTerminalAskStatus } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import {
  countWorkstreamQuestions,
  workstreamQuestionTotal,
  type WorkstreamOpenAsk,
  type WorkstreamQuestionCounts
} from '../../../shared/fork-workstreams/workstream-questions'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import {
  computeMemberSessions,
  selectLiaisonState,
  selectWorkstreamRollup,
  workstreamsByIdOf,
  type WorkstreamSessionState
} from './workstream-selectors'

const NO_QUESTIONS: WorkstreamQuestionCounts = {
  decisions: 0,
  liaison: 0,
  orchestrator: 0,
  escalations: 0
}

function homeSessionPhases(
  state: WorkstreamSessionState,
  workstream: Workstream
): { sessionIds: ReadonlySet<string>; sessions: ReturnType<typeof computeMemberSessions> } {
  const sessionIds = new Set<string>()
  for (const sessionId of [
    workstream.orchestrator.agentSessionId,
    workstream.liaison?.agentSessionId
  ]) {
    if (sessionId) {
      sessionIds.add(sessionId)
    }
  }
  const sessions =
    sessionIds.size === 0
      ? []
      : computeMemberSessions(state, workstream, { extraSessionIds: sessionIds })
  return { sessionIds, sessions }
}

function blockedHomeSessions(
  state: WorkstreamSessionState,
  workstream: Workstream
): { liaison: boolean; orchestrator: boolean } {
  const { sessions } = homeSessionPhases(state, workstream)
  const blocked = (sessionId: string | null | undefined): boolean =>
    !!sessionId &&
    sessions.some((session) => session.sessionId === sessionId && session.phase === 'needs-you')
  return {
    liaison: blocked(workstream.liaison?.agentSessionId),
    orchestrator: blocked(workstream.orchestrator.agentSessionId)
  }
}

const lastQuestionsById = new Map<string, WorkstreamQuestionCounts>()

/** What the workstream's liaison, orchestrator and decisions have waiting on you. Same object while the counts hold. */
export function selectWorkstreamQuestions(
  state: WorkstreamSessionState,
  workstreamId: string
): WorkstreamQuestionCounts {
  const workstream = workstreamsByIdOf(state)[workstreamId]
  if (!workstream) {
    lastQuestionsById.delete(workstreamId)
    return NO_QUESTIONS
  }
  const openAsks: WorkstreamOpenAsk[] = []
  for (const ask of state.globalAsks) {
    if (ask.callerSessionId && !isTerminalAskStatus(ask.status)) {
      openAsks.push({
        askId: ask.askId,
        paneKey: null,
        callerSessionId: ask.callerSessionId,
        worktreeId: ask.worktreeId,
        escalation: false
      })
    }
  }
  for (const sessionId of [
    workstream.orchestrator.agentSessionId,
    workstream.liaison?.agentSessionId
  ]) {
    if (!sessionId) {
      continue
    }
    const paneKey = structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
    for (const ask of state.pendingAsksByPaneKey[paneKey] ?? []) {
      if (!isTerminalAskStatus(ask.status)) {
        openAsks.push({ askId: ask.askId, paneKey, escalation: false })
      }
    }
  }
  const next = countWorkstreamQuestions(
    workstream,
    openAsks,
    blockedHomeSessions(state, workstream)
  )
  const previous = lastQuestionsById.get(workstreamId)
  if (
    previous &&
    previous.decisions === next.decisions &&
    previous.liaison === next.liaison &&
    previous.orchestrator === next.orchestrator &&
    previous.escalations === next.escalations
  ) {
    return previous
  }
  lastQuestionsById.set(workstreamId, next)
  return next
}

/** The single status the workstream's dashboard row shows, in priority order. */
export type WorkstreamRowSignal =
  | { kind: 'needs-you'; count: number }
  | { kind: 'liaison-down' }
  | { kind: 'working' }
  | { kind: 'idle' }

const LIAISON_DOWN_SIGNAL: WorkstreamRowSignal = { kind: 'liaison-down' }
const WORKING_SIGNAL: WorkstreamRowSignal = { kind: 'working' }
const IDLE_SIGNAL: WorkstreamRowSignal = { kind: 'idle' }

const lastNeedsYouSignalById = new Map<string, WorkstreamRowSignal>()

function homeSessionIsWorking(state: WorkstreamSessionState, workstream: Workstream): boolean {
  const { sessionIds, sessions } = homeSessionPhases(state, workstream)
  return sessions.some(
    (session) => sessionIds.has(session.sessionId) && session.phase === 'working'
  )
}

/**
 * What the dashboard row shows: decisions, worker sessions and the home chats' asks waiting on you, then a liaison that
 * is on but stopped, then any session working, else nothing. Same object while the signal holds.
 */
export function selectWorkstreamRowSignal(
  state: WorkstreamSessionState,
  workstream: Workstream
): WorkstreamRowSignal {
  const rollup = selectWorkstreamRollup(state, workstream.id)
  const needsYou = workstreamQuestionTotal(
    rollup.needsYou,
    selectWorkstreamQuestions(state, workstream.id)
  )
  if (needsYou > 0) {
    const previous = lastNeedsYouSignalById.get(workstream.id)
    if (previous?.kind === 'needs-you' && previous.count === needsYou) {
      return previous
    }
    const next: WorkstreamRowSignal = { kind: 'needs-you', count: needsYou }
    lastNeedsYouSignalById.set(workstream.id, next)
    return next
  }
  lastNeedsYouSignalById.delete(workstream.id)
  if (selectLiaisonState(state, workstream.id) === 'stopped') {
    return LIAISON_DOWN_SIGNAL
  }
  if (rollup.working > 0 || homeSessionIsWorking(state, workstream)) {
    return WORKING_SIGNAL
  }
  return IDLE_SIGNAL
}

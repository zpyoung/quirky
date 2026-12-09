import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  selectWorkstreamHomeHostId,
  selectWorkstreamMemberSessions,
  type WorkstreamMemberSession
} from '@/fork-workstreams/workstream-selectors'
import { isTerminalAskStatus } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { useShallow } from 'zustand/react/shallow'

const NO_WORKERS: readonly WorkstreamMemberSession[] = []

export function useChatWorkstreamWorkers(workstream: Workstream | null, hostId: string) {
  const sessions = useAppStore((state) =>
    workstream && selectWorkstreamHomeHostId(state, workstream) === hostId
      ? selectWorkstreamMemberSessions(state, workstream.id)
      : NO_WORKERS
  )
  const orchestratorId = workstream?.orchestrator.agentSessionId
  const liaisonId = workstream?.liaison?.agentSessionId
  const members = useMemo(
    () =>
      sessions.filter(
        (session) => session.sessionId !== orchestratorId && session.sessionId !== liaisonId
      ),
    [sessions, orchestratorId, liaisonId]
  )
  const attention = useAppStore(
    useShallow((state) =>
      members.map((session) =>
        Boolean(
          state.pendingAsksByPaneKey[session.paneKey]?.some(
            (ask) => !isTerminalAskStatus(ask.status)
          )
        )
      )
    )
  )
  return useMemo(
    () =>
      members.map((session, index): WorkstreamMemberSession => {
        const workerHostId =
          hostId.startsWith('runtime:') && session.hostId === 'local' ? hostId : session.hostId
        const phase = attention[index] ? 'needs-you' : session.phase
        return workerHostId === session.hostId && phase === session.phase
          ? session
          : { ...session, hostId: workerHostId, phase }
      }),
    [members, attention, hostId]
  )
}

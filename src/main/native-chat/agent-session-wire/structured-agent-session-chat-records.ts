import { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import { harnessStarts } from '../../pi/harness-bridge/harness-start-record'
import type { HostInitiatedSessionMutations } from './structured-agent-session-host-mutations'
import {
  createHostChangeOwnership,
  type HostChangeOwnership
} from '../change-ownership/host-change-ownership'
import type { ChatDelegation } from '../delegation/chat-delegation'
import { createHostChatContext } from '../chat-context/host-chat-context'
import { createHostCheckPlan } from '../check-plan/host-check-plan'
import { createChatWorkFacts } from '../check-plan/chat-work-facts'
import { createHostProjectKnowledge } from '../project-knowledge/host-project-knowledge'
import { FreshStartRecords } from '../fresh-start/fresh-start-records'
import { FileChangeNotes } from '../turn-review/revert/file-change-notes'
import { PiCandidateCheckpointRecords } from '../turn-review/candidate-checkpoints/pi-candidate-checkpoint-records'
import { releasePurgedCandidateTrees } from '../turn-review/candidate-checkpoints/pi-candidate-objective-authority'
import { TurnUndoRecords } from '../turn-review/undo/turn-undo-records'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'

/** What a host stores about a chat beside its journal, and forgets with it. */
export function createHostChatRecords(
  deps: () => StructuredAgentSessionHostDeps,
  delegationOf: (sessionId: string) => ChatDelegation | null = () => null,
  mutations?: () => HostInitiatedSessionMutations,
  journalOf?: (sessionId: string) => AgentSessionJournal | undefined
) {
  const harnessRecords = new HarnessBridgeRecords(() => deps().journalDatabase)
  const fileChangeNotes = new FileChangeNotes(() => deps().journalDatabase)
  const turnUndos = new TurnUndoRecords(() => deps().journalDatabase)
  const candidateCheckpoints = new PiCandidateCheckpointRecords(() => deps().journalDatabase)
  const freshStarts = new FreshStartRecords(() => deps().journalDatabase, journalOf)
  // A late CI failure resumes only chats whose person turned check-correction on at their last start.
  const sendCorrection = async (input: {
    sessionId: string
    text: string
    clientOperationId: string
  }) => {
    const hostMutations = mutations?.()
    if (!hostMutations) {
      return 'refused' as const
    }
    const result = await hostMutations.sendTurn(input.sessionId, input.text, {
      clientOperationId: input.clientOperationId,
      callerKey: 'host:ci-resume'
    })
    if (!result.ok) {
      return 'refused' as const
    }
    return 'queued' in result.value ? ('queued' as const) : ('sent' as const)
  }
  const correctionTurnedOn = (sessionId: string): boolean =>
    harnessStarts(harnessRecords, sessionId)
      .at(-1)
      ?.configuration.modules.includes('check-correction') ?? false
  const checkPlan = createHostCheckPlan(
    deps,
    (sessionId) => freshStarts.replacedRequest(sessionId),
    (sessionId) => changeOwnership.held(sessionId),
    mutations ? { send: sendCorrection, correctionTurnedOn } : undefined,
    (sessionId) => deps().onChecklistPublished?.(sessionId)
  )
  const changeOwnership: HostChangeOwnership = createHostChangeOwnership(
    deps,
    harnessRecords,
    {
      files: (sessionId) => checkPlan.of(sessionId).files(),
      isWorking: checkPlan.isWorking,
      isUntouched: checkPlan.isUntouched,
      recheck: checkPlan.recheck
    },
    delegationOf
  )
  const chatContext = createHostChatContext(deps, harnessRecords, (sessionId) =>
    projectKnowledge.next(sessionId)
  )
  // A project's knowledge outlives the chats it came from, so forgetting one doesn't touch it.
  const projectKnowledge = createHostProjectKnowledge(deps, {
    reports: harnessRecords,
    checks: checkPlan.of,
    instructions: chatContext.instructions,
    sent: chatContext.knowledgeSent
  })
  return {
    fileChangeNotes,
    editVersions: harnessRecords.editVersions,
    turnUndos,
    candidateCheckpoints,
    freshStarts,
    chatContext,
    checkPlan,
    changeOwnership,
    projectKnowledge,
    workFacts: createChatWorkFacts(
      () => deps().journalDatabase,
      checkPlan,
      harnessRecords,
      freshStarts,
      (sessionId) => deps().store.getRecord(sessionId) !== null
    ),
    async forget(sessionId: string): Promise<void> {
      for (const records of [
        fileChangeNotes,
        harnessRecords,
        turnUndos,
        freshStarts,
        chatContext,
        checkPlan,
        changeOwnership
      ]) {
        records.forget(sessionId)
      }
      await releasePurgedCandidateTrees(candidateCheckpoints, sessionId)
      candidateCheckpoints.forget(sessionId)
    }
  }
}

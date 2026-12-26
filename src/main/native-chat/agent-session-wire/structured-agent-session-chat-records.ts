import { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import { createHostChatContext } from '../chat-context/host-chat-context'
import { createHostCheckPlan } from '../check-plan/host-check-plan'
import { createChatWorkFacts } from '../check-plan/chat-work-facts'
import { createHostProjectKnowledge } from '../project-knowledge/host-project-knowledge'
import { FreshStartRecords } from '../fresh-start/fresh-start-records'
import { FileChangeNotes } from '../turn-review/revert/file-change-notes'
import { PiCandidateCheckpointRecords } from '../turn-review/candidate-checkpoints/pi-candidate-checkpoint-records'
import { TurnUndoRecords } from '../turn-review/undo/turn-undo-records'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

/** What a host stores about a chat beside its journal, and forgets with it. */
export function createHostChatRecords(deps: () => StructuredAgentSessionHostDeps) {
  const harnessRecords = new HarnessBridgeRecords(() => deps().journalDatabase)
  const fileChangeNotes = new FileChangeNotes(() => deps().journalDatabase)
  const turnUndos = new TurnUndoRecords(() => deps().journalDatabase)
  const candidateCheckpoints = new PiCandidateCheckpointRecords(() => deps().journalDatabase)
  const freshStarts = new FreshStartRecords(() => deps().journalDatabase)
  const checkPlan = createHostCheckPlan(deps, (sessionId) => freshStarts.replacedRequest(sessionId))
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
    projectKnowledge,
    workFacts: createChatWorkFacts(
      () => deps().journalDatabase,
      checkPlan,
      harnessRecords,
      freshStarts,
      (sessionId) => deps().store.getRecord(sessionId) !== null
    ),
    forget(sessionId: string): void {
      for (const records of [
        fileChangeNotes,
        harnessRecords,
        turnUndos,
        candidateCheckpoints,
        freshStarts,
        chatContext,
        checkPlan
      ]) {
        records.forget(sessionId)
      }
    }
  }
}

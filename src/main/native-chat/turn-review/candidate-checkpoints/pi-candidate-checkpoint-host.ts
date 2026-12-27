// The host's side of Pi candidate checkpoints: admit a request, refuse while the agent works,
// restore only through the workspace fence, then owe the agent a note and stale its checks.
// Restoring never appends a chat item and never moves the conversation; the note is the same
// file-change note a turn undo leaves for Pi's next message.

import type { AgentSessionMutationResult } from '../../../../shared/agent-session-wire'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
  type AgentSessionCandidateCheckpointExportCleanupParams,
  type AgentSessionCandidateCheckpointExportParams,
  type AgentSessionCandidateCheckpointExportsParams,
  type AgentSessionCandidateCheckpointObjectiveParams,
  type AgentSessionCandidateCheckpointObjectiveSetParams,
  type AgentSessionCandidateCheckpointPreviewParams,
  type AgentSessionCandidateCheckpointPromoteParams,
  type AgentSessionCandidateCheckpointRecordParams,
  type AgentSessionCandidateCheckpointsParams,
  type AgentSessionCandidateCheckpointRestoreParams
} from '../../../../shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import { agentSessionRefusalError } from '../../../../shared/agent-session-wire-refusals'
import type {
  PiCandidateObjectiveState,
  PiCandidatePreview,
  PiCandidateRecordResult
} from '../../../../shared/pi-candidate-checkpoint'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { hostStructuredAgentSessionCurrentWork } from '../../agent-session-wire/structured-agent-session-host-current-work'
import type { StructuredAgentSessionCaller } from '../../agent-session-wire/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from '../../agent-session-wire/structured-agent-session-mutation-context'
import { AGENT_SESSION_NOT_ATTACHED } from '../../agent-session-wire/structured-agent-session-mutation-refusals'
import type { StructuredAgentSessionRewindCheckpoints } from '../../checkpoints/rewind-checkpoint-host'
import { digestOf } from '../../check-plan/check-policy'
import type { CheckEvidenceNow } from '../../check-plan/host-check-plan'
import type { FileChangeNotes } from '../revert/file-change-notes'
import { hostTurnWorkspace } from '../snapshots/host-turn-workspace'
import type { PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'
import { PiCandidateCheckpoints } from './pi-candidate-checkpoints'
import { PiCandidateExports } from './pi-candidate-exports'
import { currentCandidateObjectiveRevision } from './pi-candidate-objective-authority'

type HostCandidateDeps = {
  context: () => StructuredAgentSessionMutationContext
  checkpoints: () => Pick<StructuredAgentSessionRewindCheckpoints, 'runWithWorkspaceRestoreFence'>
  records: {
    editVersions: Pick<EditVersions, 'latestPosition' | 'provenPathsSince'>
    candidateCheckpoints: PiCandidateCheckpointRecords
    fileChangeNotes: FileChangeNotes
  }
  checkPlan: {
    refresh(sessionId: string): Promise<unknown>
    evidenceNow(sessionId: string): Promise<CheckEvidenceNow>
  }
}

export function createHostCandidateCheckpoints(host: HostCandidateDeps) {
  const { editVersions, candidateCheckpoints: records, fileChangeNotes } = host.records
  const deps = () => host.context().deps

  const workspace = async (sessionId: string) => {
    const found = await hostTurnWorkspace(deps(), sessionId).catch(() => null)
    const record = deps().store.getRecord(sessionId)
    if (!found || !record) {
      return null
    }
    return { id: record.location.workspaceId, folder: found.directory }
  }

  const candidates = new PiCandidateCheckpoints({
    records,
    versions: editVersions,
    workspace,
    gateway: () => deps().unsavedText,
    fence: (sessionId, folder, task) =>
      host.checkpoints().runWithWorkspaceRestoreFence(sessionId, folder, task),
    owe: (sessionId, operationId, paths) => {
      if (paths.length > 0) {
        fileChangeNotes.add(sessionId, `candidate-restore:${operationId}`, paths)
      }
    },
    logger: { warn: (message, fields) => deps().logger.warn(message, fields) },
    proofFor: async (sessionId, args) =>
      hostProof(host.checkPlan, records, workspace, sessionId, args)
  })

  const candidateExports = new PiCandidateExports({
    records,
    workspace,
    logger: { warn: (message, fields) => deps().logger.warn(message, fields) }
  })
  const working = (sessionId: string): boolean => {
    const { store } = deps()
    const { sessions } = host.context()
    return hostStructuredAgentSessionCurrentWork({ store, sessions }, sessionId)?.working() === true
  }

  return {
    settleInterrupted: () => candidates.settleInterrupted(),

    async onOpened(sessionId: string): Promise<void> {
      try {
        await candidates.settleInterrupted()
      } catch (error) {
        deps().logger.warn('settling interrupted candidate restores failed', {
          scope: 'pi-candidates',
          sessionId,
          error
        })
      }
    },

    async list({ sessionId, objectiveRevision }: AgentSessionCandidateCheckpointsParams) {
      return candidates.list(sessionId, objectiveRevision)
    },

    async objective({
      sessionId
    }: AgentSessionCandidateCheckpointObjectiveParams): Promise<PiCandidateObjectiveState> {
      const state = await candidates.objectiveState(sessionId)
      if (!state) {
        // No objective answer is told apart from the legacy revision: the store could not be
        // read, or the chat is not on this host. Clients treat this as unavailable.
        throw agentSessionRefusalError('agent_session_journal_unreadable', {
          reason: 'journalUnavailable'
        })
      }
      return state
    },

    async setObjective({
      sessionId,
      expectedCurrent,
      label
    }: AgentSessionCandidateCheckpointObjectiveSetParams) {
      if (working(sessionId)) {
        return { ok: false, reason: 'busy' as const }
      }
      return candidates.setObjective(sessionId, {
        expectedCurrent,
        ...(label !== undefined ? { label } : {})
      })
    },

    async record({
      sessionId,
      objectiveRevision
    }: AgentSessionCandidateCheckpointRecordParams): Promise<PiCandidateRecordResult> {
      if (working(sessionId)) {
        return { ok: false, reason: 'busy' }
      }
      const recorded = await candidates.record(sessionId, { objectiveRevision })
      if (!recorded.ok) {
        return recorded
      }
      // host proof, when the checks pass on exactly these files, promotes what was just pinned
      const promoted = await candidates.promote(sessionId, {
        objectiveRevision,
        candidate: recorded.candidate.reference.candidate
      })
      return promoted.ok ? promoted : recorded
    },

    async promote({
      sessionId,
      objectiveRevision,
      candidate
    }: AgentSessionCandidateCheckpointPromoteParams): Promise<PiCandidateRecordResult> {
      return candidates.promote(sessionId, { objectiveRevision, candidate })
    },

    async preview({
      sessionId,
      objectiveRevision,
      candidate
    }: AgentSessionCandidateCheckpointPreviewParams): Promise<PiCandidatePreview> {
      if (working(sessionId)) {
        return { ok: false, reason: 'busy' }
      }
      return candidates.preview(sessionId, { objectiveRevision, candidate })
    },

    // Exporting only reads a pinned tree into a new folder, so a working chat does not block it;
    // the copy is disposable and cleaning it up writes nothing in the workspace.
    async exportCandidate(params: AgentSessionCandidateCheckpointExportParams) {
      return candidateExports.exportCandidate(params.sessionId, {
        objectiveRevision: params.objectiveRevision,
        candidate: params.candidate
      })
    },

    async exports(params: AgentSessionCandidateCheckpointExportsParams) {
      return candidateExports.exportsOf(params.sessionId, params.objectiveRevision)
    },

    async cleanupExport(params: AgentSessionCandidateCheckpointExportCleanupParams) {
      return candidateExports.cleanupExport(params.sessionId, params.exportId)
    },

    restore(
      caller: StructuredAgentSessionCaller,
      params: AgentSessionCandidateCheckpointRestoreParams
    ): Promise<AgentSessionMutationResult<Awaited<ReturnType<typeof candidates.restore>>>> {
      const { envelope, objectiveRevision, candidate, previewId, paths, includeNotOwned } = params
      const { sessionId, clientOperationId: operationId } = envelope
      const context = host.context()
      return mutateStructuredAgentSession(
        context,
        caller,
        envelope,
        {
          method: AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
          fields: { objectiveRevision, candidate, previewId, paths, includeNotOwned },
          // files are the host's to write, whoever owns the agent; the journal is not written
          conversationWrite: true,
          run: async () => {
            const value = await candidates.restore(sessionId, {
              objectiveRevision,
              candidate,
              previewId,
              operationId,
              ...(paths ? { paths } : {}),
              ...(includeNotOwned ? { includeNotOwned } : {}),
              working: () => working(sessionId)
            })
            if (value.ok && value.files.some((f) => f.state === 'restored')) {
              void host.checkPlan.refresh(sessionId).catch((error: unknown) => {
                deps().logger.warn('checking the plan after a candidate restore failed', {
                  scope: 'pi-candidates',
                  sessionId,
                  error
                })
              })
            }
            return { ok: true, value }
          },
          replay: () =>
            candidates.answerOf(sessionId, operationId, { objectiveRevision, candidate }),
          rerunWhenReplayMissing: () => true,
          recoverUnknownFromDurableState: true
        },
        async () => {
          if (!(await context.openConversation(sessionId))) {
            return { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
          }
          await candidates.settleInterrupted()
          return { ok: true }
        }
      )
    }
  }
}

/**
 * Proof resolved on the host, never supplied by a client: the chat's own checks must all pass on
 * the files as they stand, with no failure and nothing merely claimed by the agent, and the
 * chat's current objective must still be the candidate's objective both before and after the
 * evidence read, so validation gathered under an earlier objective cannot promote a candidate
 * of this one. The caller (`PiCandidateCheckpoints.promote`) has already established that the
 * workspace still holds exactly `input`, so the evidence is bound to that tree.
 */
async function hostProof(
  checkPlan: HostCandidateDeps['checkPlan'],
  records: PiCandidateCheckpointRecords,
  workspace: (sessionId: string) => Promise<{ id: string; folder: string } | null>,
  sessionId: string,
  args: { input: string; objectiveRevision: string }
): Promise<{ ref: string; status: 'passed'; input: string; at: number } | null> {
  const { input, objectiveRevision } = args
  const stillCurrent = async (): Promise<boolean> => {
    const found = await workspace(sessionId).catch(() => null)
    return (
      found !== null &&
      currentCandidateObjectiveRevision(records, sessionId, found.id) === objectiveRevision
    )
  }
  if (!(await stillCurrent())) {
    return null
  }
  const evidence = await checkPlan.evidenceNow(sessionId).catch(() => null)
  if (!evidence || evidence.input === null) {
    return null
  }
  // the evidence must be judged on exactly this tree: its input digest is the digest of the
  // git-worktree input naming `input`, the same identity the check plan binds results to
  const judged = digestOf({ kind: 'git-worktree', base: null, head: input, changes: 'clean' })
  if (evidence.input !== judged) {
    return null
  }
  if (
    evidence.items.length === 0 ||
    evidence.items.some((item) => item.status !== 'passed') ||
    Object.keys(evidence.failures).length > 0 ||
    evidence.claimed.length > 0
  ) {
    return null
  }
  if (!(await stillCurrent())) {
    return null
  }
  return { ref: `check-plan:${evidence.input}`, status: 'passed', input, at: Date.now() }
}

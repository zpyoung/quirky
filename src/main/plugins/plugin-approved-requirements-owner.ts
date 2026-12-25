import { ObjectiveEnrollmentPayloadSchema } from '../../shared/fork-heimdall-objective/contract-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { composeWorktreeId } from '../../shared/worktree/id'
import type { ObjectiveWorkspaceTarget } from '../fork-heimdall-objective/content-identity'
import {
  judgeLiveRequirements,
  objectiveTreeReads
} from '../fork-heimdall-objective/live-requirement-verification'
import type { ObjectiveStore } from '../fork-heimdall-objective/objective-store'
import { enrolledSourceChanged } from '../fork-heimdall-objective/requirement-proposal'
import type {
  ApprovedRequirementsPort,
  EnrolledObjective,
  ObjectiveApproval
} from './plugin-approved-requirements'
import { judgedRequirements } from './requirement-verdict-projection'

/** The first two throw while Heimdall isn't bound to this runtime. */
export type HeimdallObjectives = {
  watchers: () => Promise<readonly { enrollment: WatcherEnrollment }[]>
  objectiveStore: () => ObjectiveStore
  /** Rejects when the workspace is gone or lives on another host. */
  resolveTarget: (enrollment: WatcherEnrollment) => Promise<ObjectiveWorkspaceTarget>
}

export function approvedRequirementsOwner(heimdall: HeimdallObjectives): ApprovedRequirementsPort {
  return {
    objectives: async () => {
      try {
        const objectiveStore = heimdall.objectiveStore()
        return (await heimdall.watchers())
          .filter(({ enrollment }) => enrollment.kind === 'objective')
          .map(({ enrollment }) => enrolledObjective(enrollment, objectiveStore, heimdall))
      } catch {
        return null
      }
    }
  }
}

function enrolledObjective(
  enrollment: WatcherEnrollment,
  objectiveStore: ObjectiveStore,
  { resolveTarget }: Pick<HeimdallObjectives, 'resolveTarget'>
): EnrolledObjective {
  const { watcherId, repoId, worktreeId, workspacePath } = enrollment
  const { requirements, requirementVerification } = objectiveStore
  return {
    objectiveId: watcherId,
    workspaceId: worktreeId?.startsWith('folder:')
      ? worktreeId
      : `worktree:${worktreeId ?? composeWorktreeId(repoId, workspacePath)}`,
    repoId,
    createdAtMs: enrollment.createdAtMs,
    ended: enrollment.terminalAtMs !== null,
    approval: () => {
      try {
        return approvalOf(watcherId, enrollment.kindPayload, requirements)
      } catch {
        // One damaged row must not hide the other objectives.
        return { status: 'unreadable' }
      }
    },
    revision: (revision) => requirements.approved(watcherId, revision),
    verification: {
      hasReviews: () => requirementVerification.hasVerdicts(watcherId),
      readFiles: (deadlineMs) =>
        objectiveTreeReads(objectiveStore).read(
          watcherId,
          () => resolveTarget(enrollment),
          deadlineMs
        ),
      judge: (files, requirementId) => {
        const contract = ObjectiveEnrollmentPayloadSchema.parse(enrollment.kindPayload)
        const judged = judgeLiveRequirements({ objectiveStore, enrollment, contract, files })
        return judged ? judgedRequirements(judged, requirementId) : null
      }
    }
  }
}

function approvalOf(
  watcherId: string,
  payload: unknown,
  requirements: ObjectiveStore['requirements']
): ObjectiveApproval {
  const contract = ObjectiveEnrollmentPayloadSchema.safeParse(payload).data
  if (!contract) {
    return { status: 'unreadable' }
  }
  const state = requirements.state(watcherId, contract)
  if (!state) {
    return { status: 'not-tracked' }
  }
  const reason = requirements.unsupportedReason(contract)
  if (reason) {
    return { status: 'unsupported', reason }
  }
  const changePending = state.pending !== null
  const approved = requirements.approved(watcherId)
  return approved
    ? {
        status: 'approved',
        revision: approved.revision,
        sourceDigest: approved.sourceDigest,
        changePending,
        sourceChanged: enrolledSourceChanged(contract, approved)
      }
    : { status: 'awaiting-approval', changePending }
}

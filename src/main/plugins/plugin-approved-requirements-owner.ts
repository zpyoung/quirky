import { ObjectiveEnrollmentPayloadSchema } from '../../shared/fork-heimdall-objective/contract-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { composeWorktreeId } from '../../shared/worktree/id'
import type { ObjectiveStoreRequirements } from '../fork-heimdall-objective/objective-store-requirements'
import { enrolledSourceChanged } from '../fork-heimdall-objective/requirement-proposal'
import type {
  ApprovedRequirementsPort,
  EnrolledObjective,
  ObjectiveApproval
} from './plugin-approved-requirements'

type StoredRequirements = Pick<
  ObjectiveStoreRequirements,
  'state' | 'approved' | 'unsupportedReason'
>

/** Both throw while Heimdall isn't bound to this runtime. */
export type HeimdallObjectives = {
  watchers: () => Promise<readonly { enrollment: WatcherEnrollment }[]>
  requirements: () => StoredRequirements
}

export function approvedRequirementsOwner(heimdall: HeimdallObjectives): ApprovedRequirementsPort {
  return {
    objectives: async () => {
      try {
        const requirements = heimdall.requirements()
        return (await heimdall.watchers())
          .filter(({ enrollment }) => enrollment.kind === 'objective')
          .map(({ enrollment }) => enrolledObjective(enrollment, requirements))
      } catch {
        return null
      }
    }
  }
}

function enrolledObjective(
  { watcherId, repoId, worktreeId, workspacePath, ...enrollment }: WatcherEnrollment,
  requirements: StoredRequirements
): EnrolledObjective {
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
    revision: (revision) => requirements.approved(watcherId, revision)
  }
}

function approvalOf(
  watcherId: string,
  payload: unknown,
  requirements: StoredRequirements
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

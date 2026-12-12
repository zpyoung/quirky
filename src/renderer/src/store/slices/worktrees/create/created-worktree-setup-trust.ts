import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { confirmCreatedWorktreeSetupContent } from '@/lib/ensure-hooks-confirmed'
import type { ExecutionHostId } from '../../../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import type {
  CreateWorktreeResult,
  RunApprovedWorktreeSetupArgs,
  RunApprovedWorktreeSetupResult
} from '../../../../../../shared/worktree/create-types'

// Long enough to reach the action; the workspace itself is already usable.
const SETUP_SKIPPED_TOAST_MS = 15_000

type CreatedWorktreeSetupReview = {
  getState: () => AppState
  repoId: string
  hostId: ExecutionHostId | undefined
  worktreeId: string
  target: RuntimeClientTarget
}

/**
 * The host created the workspace but skipped setup because its branch's commands differ from the
 * approved ones. Show those commands; approving runs them in the workspace, declining leaves a
 * toast that reopens the review.
 */
export function reviewSetupTrustMismatch(
  getState: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  result: Pick<CreateWorktreeResult, 'setupTrustMismatch' | 'worktree'>,
  target: RuntimeClientTarget
): void {
  const mismatch = result.setupTrustMismatch
  if (!mismatch) {
    return
  }
  reviewCreatedWorktreeSetup(
    { getState, repoId, hostId, worktreeId: result.worktree.id, target },
    mismatch.scriptContent
  )
}

function reviewCreatedWorktreeSetup(
  review: CreatedWorktreeSetupReview,
  scriptContent: string
): void {
  void (async () => {
    const approval = await confirmCreatedWorktreeSetupContent(
      review.getState,
      review.repoId,
      scriptContent,
      review.hostId
    )
    if (approval.decision !== 'run' || approval.approvedContentHash === undefined) {
      showSetupSkippedToast(review, scriptContent)
      return
    }
    const outcome = await runApprovedWorktreeSetup(review.target, {
      worktreeId: review.worktreeId,
      approvedSetupHash: approval.approvedContentHash
    })
    if (outcome.status === 'mismatch') {
      // The file changed again after the review; offer the new content rather than run the old.
      showSetupSkippedToast(review, outcome.setupTrustMismatch.scriptContent, 'changed-again')
    } else if (outcome.status === 'unsupported') {
      toast.warning(
        translate(
          'worktree.setupTrust.hostUnsupported',
          'Approved. Update Quirky on the workspace host to run setup for an existing workspace.'
        )
      )
    } else if (outcome.status === 'host_only') {
      toast.warning(
        translate(
          'worktree.setupTrust.hostOnly',
          "Setup didn't run. Open this workspace in Quirky on its host and review the setup commands there."
        ),
        { duration: SETUP_SKIPPED_TOAST_MS }
      )
    }
  })().catch((error: unknown) => {
    console.error('Failed to run the approved workspace setup:', error)
    toast.error(translate('worktree.setupTrust.runFailed', 'Could not start setup.'))
  })
}

function showSetupSkippedToast(
  review: CreatedWorktreeSetupReview,
  scriptContent: string,
  reason: 'declined' | 'changed-again' = 'declined'
): void {
  toast.warning(
    reason === 'changed-again'
      ? translate(
          'worktree.setupTrust.changedAgain',
          "Setup didn't run: this workspace's quirky.yaml changed again since you reviewed it."
        )
      : translate(
          'worktree.setupTrust.createdBranchSkipped',
          "Setup didn't run: this workspace's branch has different quirky.yaml setup commands than the ones you approved."
        ),
    {
      duration: SETUP_SKIPPED_TOAST_MS,
      action: {
        label: translate('worktree.setupTrust.reviewAction', 'Review setup'),
        onClick: () => reviewCreatedWorktreeSetup(review, scriptContent)
      }
    }
  )
}

async function runApprovedWorktreeSetup(
  target: RuntimeClientTarget,
  args: RunApprovedWorktreeSetupArgs
): Promise<RunApprovedWorktreeSetupResult> {
  if (target.kind === 'environment') {
    // a paired connection proves a device, not that the owner is at the host
    return { status: 'host_only' }
  }
  const run = window.api.worktrees.runApprovedSetup
  return run ? run(args) : { status: 'unsupported' }
}

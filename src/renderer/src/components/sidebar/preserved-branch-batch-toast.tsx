import { Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { mapWithConcurrency } from '../../../../shared/map-with-concurrency'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { Button } from '../ui/button'
import type { PreservedBranchCleanup } from '@/lib/preserved-branch-cleanup'

const BRANCH_REPO_DELETE_CONCURRENCY = 4

export type ActionablePreservedBranch = PreservedBranchCleanup & { expectedHead: string }

type PreservedBranchDeleteResult = {
  branch: ActionablePreservedBranch
  result: { ok: true; deleted: true } | { ok: false; error: string }
}

function PreservedBranchBatchToastCard({
  removedWorkspaces,
  branchesLine,
  onReview,
  onDismiss
}: {
  removedWorkspaces: string
  branchesLine: string
  onReview?: () => void
  onDismiss: () => void
}): React.JSX.Element {
  return (
    <div
      data-toast-card
      className="ml-auto flex w-80 max-w-[calc(100vw-2rem)] items-center gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-floating"
    >
      <div className="min-w-0 flex-1 text-sm wrap-anywhere">
        <div>{removedWorkspaces}</div>
        <div className={onReview ? 'font-medium' : 'text-muted-foreground'}>{branchesLine}</div>
      </div>
      {onReview ? (
        <Button type="button" variant="outline" size="sm" onClick={onReview}>
          {translate('auto.components.sidebar.preserved.branch.batch.toast.review', 'Review')}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={translate('common.close', 'Close')}
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

export function showPreservedBranchBatchToast(
  workspaceCount: number,
  branches: readonly PreservedBranchCleanup[]
): void {
  if (branches.length === 0) {
    return
  }
  const actionableCount = branches.filter((branch) => branch.expectedHead).length
  const toastId = `preserved-branch-batch:${branches[0].worktreeId}:${branches.length}`
  const removedWorkspaces = translate(
    'auto.components.sidebar.preserved.branch.batch.toast.cea24c2b7d',
    '{{count}} workspaces removed',
    { count: workspaceCount, defaultValue_one: '{{count}} workspace removed' }
  )
  const branchesLine =
    actionableCount > 0
      ? translate(
          'auto.components.sidebar.preserved.branch.batch.toast.branchesToReview',
          '{{count}} branches to review',
          { count: actionableCount, defaultValue_one: '{{count}} branch to review' }
        )
      : translate(
          'auto.components.sidebar.preserved.branch.batch.toast.0e0379f24a',
          '{{count}} branches kept',
          { count: branches.length, defaultValue_one: '{{count}} branch kept' }
        )
  const onReview = (): void => {
    useAppStore.getState().openModal('preserved-branch-review', { branches })
    toast.dismiss(toastId)
  }

  toast.custom(
    () => (
      <PreservedBranchBatchToastCard
        removedWorkspaces={removedWorkspaces}
        branchesLine={branchesLine}
        onReview={actionableCount > 0 ? onReview : undefined}
        onDismiss={() => toast.dismiss(toastId)}
      />
    ),
    {
      id: toastId,
      closeButton: false,
      unstyled: true,
      dismissible: true,
      ...(actionableCount > 0 ? { duration: Infinity } : {})
    }
  )
}

export async function forceDeletePreservedBranchBatch(
  branches: readonly ActionablePreservedBranch[]
): Promise<void> {
  if (branches.length === 0) {
    return
  }
  const progressToastId = `force-delete-branch-batch:${branches[0].worktreeId}:${branches.length}`
  toast.loading(
    translate(
      'auto.components.sidebar.preserved.branch.batch.toast.e61d78054f',
      'Deleting local branches: {{value0}}',
      { value0: branches.length }
    ),
    { id: progressToastId }
  )
  const branchesByRepo = new Map<string, ActionablePreservedBranch[]>()
  for (const branch of branches) {
    const repoId = getRepoIdFromWorktreeId(branch.worktreeId)
    const repoBranches = branchesByRepo.get(repoId)
    if (repoBranches) {
      repoBranches.push(branch)
    } else {
      branchesByRepo.set(repoId, [branch])
    }
  }
  const groupResults = await mapWithConcurrency(
    [...branchesByRepo.values()],
    BRANCH_REPO_DELETE_CONCURRENCY,
    async (repoBranches) => {
      const results: PreservedBranchDeleteResult[] = []
      for (const branch of repoBranches) {
        results.push({
          branch,
          result: await useAppStore
            .getState()
            .forceDeletePreservedBranch(branch.worktreeId, branch.branchName, branch.expectedHead, {
              suppressToast: true,
              ...(branch.hostId ? { hostId: branch.hostId } : {}),
              ...(branch.runtimeEnvironmentId
                ? { runtimeEnvironmentId: branch.runtimeEnvironmentId }
                : {})
            })
        })
      }
      return results
    }
  )
  const results = groupResults.flat()
  const failures = results.filter((result) => !result.result.ok)
  if (failures.length === 0) {
    toast.success(
      translate(
        'auto.components.sidebar.preserved.branch.batch.toast.1e1a5f6763',
        'Local branches deleted: {{value0}}',
        { value0: branches.length }
      ),
      { id: progressToastId }
    )
    return
  }
  const deletedCount = branches.length - failures.length
  const description = failures
    .map(({ branch, result }) => (result.ok ? '' : `${branch.branchName}: ${result.error}`))
    .filter(Boolean)
    .join('; ')
  const failedBranches = failures.map(({ branch }) => branch)
  toast.error(
    translate(
      'auto.components.sidebar.preserved.branch.batch.toast.43d9395605',
      '{{value0}} deleted, {{value1}} not deleted',
      { value0: deletedCount, value1: failures.length }
    ),
    {
      id: progressToastId,
      description: (
        <div className="flex w-full flex-col gap-3">
          <p className="min-w-0 break-words text-sm leading-5 text-popover-foreground/80">
            {description}
          </p>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="w-full"
            onClick={() => {
              void forceDeletePreservedBranchBatch(failedBranches)
            }}
          >
            <Trash2 className="size-3.5" />
            {translate(
              'auto.components.sidebar.preserved.branch.batch.toast.d42f1f14e0',
              'Retry {{count}} Branches',
              { count: failedBranches.length }
            )}
          </Button>
        </div>
      ),
      duration: Infinity,
      dismissible: true
    }
  )
}

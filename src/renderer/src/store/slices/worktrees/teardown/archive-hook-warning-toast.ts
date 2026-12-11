import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'

type ArchiveRemovalResult = Pick<
  RemoveWorktreeResult,
  'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped'
>

type ArchiveHookWarningCopy = { message: string; description: string }

const manualHowToRun = (): string =>
  translate(
    'worktree.archiveWarning.manualHowToRun',
    'Run the archive script manually from the repository, or check Project Settings › Hooks.'
  )

/** What to tell the user when a repo with an archive script finished a delete without running it. */
export function resolveArchiveHookWarningCopy(
  removalResult: ArchiveRemovalResult | undefined,
  expectedFolderArchive = false
): ArchiveHookWarningCopy | null {
  if (removalResult?.archiveHookRan === true) {
    return null
  }
  const override = removalResult?.archiveHookOverride
  if (override) {
    return override.outcome === 'exited' && typeof override.exitCode === 'number'
      ? {
          message: translate(
            'worktree.archiveWarning.failedExited',
            'Archive script failed (exit {{exitCode}}) before deletion.',
            { exitCode: override.exitCode }
          ),
          description: translate(
            'worktree.archiveWarning.failedHowToRun',
            'Deletion continued anyway. Run the archive script manually from the repository, or check Project Settings › Hooks.'
          )
        }
      : {
          message: translate(
            'worktree.archiveWarning.failedToStart',
            "Archive script didn't run: it failed to start or finish before deletion."
          ),
          description: manualHowToRun()
        }
  }
  switch (removalResult?.archiveHookSkipped?.reason) {
    case 'checkout-missing':
      return {
        message: translate(
          'worktree.archiveWarning.checkoutMissing',
          "Archive script didn't run: the worktree checkout was already missing."
        ),
        description: translate(
          'worktree.archiveWarning.checkoutMissingHowToRun',
          'Run the archive script manually from the repository if cleanup is still needed.'
        )
      }
    case 'not-attempted':
      return {
        message: translate(
          'worktree.archiveWarning.notAttempted',
          "Archive script didn't run: the unregistered worktree checkout was deleted directly."
        ),
        description: translate(
          'worktree.archiveWarning.checkoutMissingHowToRun',
          'Run the archive script manually from the repository if cleanup is still needed.'
        )
      }
    case 'skipped':
      return {
        message: translate(
          'worktree.archiveWarning.skipped',
          "Archive script didn't run: it was skipped before deletion."
        ),
        description: manualHowToRun()
      }
    default:
      return expectedFolderArchive
        ? {
            message: translate(
              'worktree.archiveWarning.folderReceiptMissing',
              'The host did not confirm that the folder archive script ran.'
            ),
            description: translate(
              'worktree.archiveWarning.folderReceiptMissingCheck',
              'Check the shared folder before running the archive script again.'
            )
          }
        : null
  }
}

export function warnIfArchiveHookDidNotRun(
  removalResult: ArchiveRemovalResult | undefined,
  forgetLocalOnly: boolean,
  onReviewArchive?: () => void,
  expectedFolderArchive = false
): boolean {
  const copy = forgetLocalOnly
    ? null
    : resolveArchiveHookWarningCopy(removalResult, expectedFolderArchive)
  if (!copy) {
    return false
  }
  toast.warning(copy.message, {
    description: copy.description,
    duration: 10_000,
    ...(removalResult?.archiveHookSkipped?.reason === 'skipped' && onReviewArchive
      ? {
          action: {
            label: translate('sidebar.hookApproval.reviewArchive', 'Review archive script'),
            onClick: onReviewArchive
          }
        }
      : {})
  })
  return true
}

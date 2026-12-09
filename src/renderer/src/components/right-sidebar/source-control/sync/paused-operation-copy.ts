import { translate } from '@/i18n/i18n'
import type { GitPausedOperationKind } from '../../../../../../shared/git-paused-operation'

export function pausedOperationCopy(kind: GitPausedOperationKind) {
  switch (kind) {
    case 'merge':
      return {
        label: translate('scmPaused.mergePaused', 'Merge paused'),
        continueLabel: translate('scmPaused.completeMerge', 'Complete merge'),
        abortLabel: translate('scmPaused.abortMerge', 'Abort merge'),
        abortTitle: translate('scmPaused.abortMergeTitle', 'Abort merge?')
      }
    case 'rebase':
      return {
        label: translate('scmPaused.rebasePaused', 'Rebase paused'),
        continueLabel: translate('scmPaused.continueRebase', 'Continue rebase'),
        abortLabel: translate('scmPaused.abortRebase', 'Abort rebase'),
        abortTitle: translate('scmPaused.abortRebaseTitle', 'Abort rebase?')
      }
    case 'cherry-pick':
      return {
        label: translate('scmPaused.cherryPickPaused', 'Cherry-pick paused'),
        continueLabel: translate('scmPaused.continueCherryPick', 'Continue cherry-pick'),
        abortLabel: translate('scmPaused.abortCherryPick', 'Abort cherry-pick'),
        abortTitle: translate('scmPaused.abortCherryPickTitle', 'Abort cherry-pick?')
      }
    case 'revert':
      return {
        label: translate('scmPaused.revertPaused', 'Revert paused'),
        continueLabel: translate('scmPaused.continueRevert', 'Continue revert'),
        abortLabel: translate('scmPaused.abortRevert', 'Abort revert'),
        abortTitle: translate('scmPaused.abortRevertTitle', 'Abort revert?')
      }
  }
}

export function pausedAbortConfirmation(kind: GitPausedOperationKind, legacy: boolean) {
  const { abortLabel, abortTitle } = pausedOperationCopy(kind)
  return {
    title: abortTitle,
    description: legacy
      ? translate(
          'scmPaused.legacyAbortWarning',
          'This host can only abort the operation currently in progress. Aborting can discard conflict resolutions.'
        )
      : translate(
          'scmPaused.abortWarning',
          'Aborting can discard conflict resolutions made during this operation.'
        ),
    confirmLabel: abortLabel,
    confirmVariant: 'destructive' as const
  }
}

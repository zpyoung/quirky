import { translate } from '@/i18n/i18n'
import type { WorktreeAtRiskLocalFiles } from '../../../shared/worktree-at-risk-local-files'

/** ".env, local/ +2", or null when the check found no names to show. */
export function formatAtRiskLocalFileNames(files: WorktreeAtRiskLocalFiles): string | null {
  if (files.samplePaths.length === 0) {
    return null
  }
  const names = files.samplePaths.join(', ')
  if (!files.complete) {
    return translate('components.workspace.atRiskLocalFiles.namesAndMore', '{{names}} and more', {
      names
    })
  }
  const remaining = files.count - files.samplePaths.length
  return remaining > 0
    ? translate('components.workspace.atRiskLocalFiles.namesWithCount', '{{names}} +{{value0}}', {
        names,
        value0: remaining
      })
    : names
}

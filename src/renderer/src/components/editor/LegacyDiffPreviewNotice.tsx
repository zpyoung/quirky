import { translate } from '@/i18n/i18n'
import type { GitDiffTextResult } from '../../../../shared/git-diff-compare-types'

export function LegacyDiffPreviewNotice({
  encoding
}: {
  encoding: NonNullable<GitDiffTextResult['legacyEncoding']>
}) {
  return (
    <div role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
      {translate(
        'sourceControl.diff.readOnlyLegacyEncoding',
        'Read-only diff preview · {{encoding}}',
        { encoding: encoding.toUpperCase() }
      )}
    </div>
  )
}

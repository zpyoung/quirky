import {
  CalendarClock,
  Clock,
  GitCommitHorizontal,
  GitMerge,
  Network,
  type LucideIcon
} from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { getReviewStateTone } from '@/components/github/review-state-presentation'
import { WorkspaceCleanupMetadataChip } from '@/components/workspace-cleanup/workspace-cleanup-metadata-chip'
import type { WorkspaceCleanupRuleReason } from '../../../../../shared/workspace-cleanup-evaluation'
import { formatCleanupRuleReasonBadge } from './workspace-cleanup-run-labels'

const REASON_ICONS: Record<WorkspaceCleanupRuleReason, LucideIcon> = {
  merged: GitMerge,
  unchanged: GitCommitHorizontal,
  inactive: Clock,
  'automation-run': CalendarClock,
  'orchestration-worker': Network
}

/** The rule that removes, or would remove, a workspace. */
export function WorkspaceCleanupReasonChip({
  reason,
  prNumber
}: {
  reason: WorkspaceCleanupRuleReason
  prNumber?: number
}): React.JSX.Element {
  const badge = formatCleanupRuleReasonBadge(reason)
  const label =
    reason === 'merged' && prNumber !== undefined
      ? translate(
          'components.settings.workspaceCleanup.reason.mergedNumber',
          '{{label}} · #{{number}}',
          {
            label: badge,
            number: prNumber
          }
        )
      : badge
  return (
    <WorkspaceCleanupMetadataChip
      icon={REASON_ICONS[reason] ?? Clock}
      label={label}
      value={label}
      toneClassName={reason === 'merged' ? getReviewStateTone('merged') : undefined}
    />
  )
}

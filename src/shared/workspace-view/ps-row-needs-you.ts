import type { RuntimeWorktreePsSummary } from '../runtime-worktree-contracts'
import { needsYouReasons, type NeedsYouReason } from './needs-you'

/** What Needs you reads off a worktree.ps row; optional where an older host sends nothing. */
export type NeedsYouPsRow = Pick<RuntimeWorktreePsSummary, 'smartTier' | 'unread'> & {
  isArchived?: boolean
  status?: RuntimeWorktreePsSummary['status']
  unreadSource?: RuntimeWorktreePsSummary['unreadSource']
  linkedPR?: { checksStatus?: string } | null
}

/** Only a row that carries its PR's check status can say its checks fail; any other reads unknown. */
function checksFailing(row: NeedsYouPsRow): boolean | undefined {
  const status = row.linkedPR?.checksStatus
  return status === undefined ? undefined : status === 'failure'
}

/** Why a worktree.ps row needs the user, for readers without the desktop's live agent state. */
export function psRowNeedsYouReasons(row: NeedsYouPsRow): NeedsYouReason[] {
  return row.isArchived === true
    ? []
    : needsYouReasons({
        smartTier: row.smartTier,
        hasPermissionRequest: row.status === 'permission',
        hasPendingAsk: false,
        isUnread: row.unread,
        unreadSource: row.unreadSource,
        checksFailing: checksFailing(row),
        errored: false
      })
}

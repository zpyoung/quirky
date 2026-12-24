import {
  needsYouReasons,
  type NeedsYouFacts,
  type NeedsYouReason
} from '../../../src/shared/workspace-view/needs-you'
import type { Section, Worktree } from './workspace-list-types'

/** Only a row that carries its PR's check status can say its checks fail; any other reads unknown. */
function checksFailing(row: Worktree): boolean | undefined {
  const status = row.linkedPR?.checksStatus
  return status === undefined ? undefined : status === 'failure'
}

export function phoneNeedsYouFacts(row: Worktree): NeedsYouFacts {
  return {
    smartTier: row.smartTier,
    hasPermissionRequest: row.status === 'permission',
    hasPendingAsk: false,
    isUnread: row.unread,
    unreadSource: row.unreadSource,
    checksFailing: checksFailing(row),
    errored: false
  }
}

export function phoneNeedsYouReasons(row: Worktree): NeedsYouReason[] {
  return row.isArchived === true ? [] : needsYouReasons(phoneNeedsYouFacts(row))
}

export function countNeedsYouRows(rows: readonly Worktree[]): number {
  return rows.filter((row) => phoneNeedsYouReasons(row).length > 0).length
}

/** The sections cut to the rows that need the user, each tagged with why; empty sections drop. */
export function narrowSectionsToNeedsYou(sections: readonly Section[]): Section[] {
  return sections.flatMap((section) => {
    const data = section.data.flatMap((row) => {
      const reasons = phoneNeedsYouReasons(row)
      return reasons.length > 0 ? [{ ...row, needsYouReasons: reasons }] : []
    })
    return data.length > 0
      ? [{ ...section, data, count: section.count === undefined ? undefined : data.length }]
      : []
  })
}

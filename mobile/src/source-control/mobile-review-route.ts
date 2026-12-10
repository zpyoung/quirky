import type { MobileGitStagingArea } from './mobile-git-status'

export type MobileReviewRouteArea = MobileGitStagingArea | 'branch'

export type MobileReviewRouteTarget = {
  hostId: string
  worktreeId: string
  worktreeName: string
  filePath: string
  area: MobileReviewRouteArea
  commitOid?: string
  line?: number
  sectionOnly?: boolean
}

export function buildMobileReviewFileRoute(target: MobileReviewRouteTarget): string {
  const params = new URLSearchParams()
  // Why: open the tapped file first (via file/area) while keeping the full
  // changed-file queue so next/previous still walks every file — scope is the
  // queue filter, not the position, so it stays 'all'.
  params.set(
    'scope',
    target.sectionOnly ? (target.area === 'untracked' ? 'unstaged' : target.area) : 'all'
  )
  params.set('file', target.filePath)
  params.set('area', target.area)
  if (target.commitOid) {
    params.set('commit', target.commitOid)
  }
  if (target.line !== undefined) {
    params.set('line', String(target.line))
  }
  if (target.worktreeName) {
    params.set('name', target.worktreeName)
  }
  return `/h/${encodeURIComponent(target.hostId)}/review/${encodeURIComponent(
    target.worktreeId
  )}?${params.toString()}`
}

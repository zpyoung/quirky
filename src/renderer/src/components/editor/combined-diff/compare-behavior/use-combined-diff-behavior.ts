import { useMemo, useState } from 'react'
import type { ReviewBehaviorListProps } from '@/components/behavior-review/ReviewBehaviorList'
import { useBehaviorDisclosure } from '@/components/behavior-review/use-behavior-disclosure'
import {
  useReviewBehavior,
  type ReviewBehavior
} from '@/components/behavior-review/use-review-behavior'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import { translate } from '@/i18n/i18n'
import type { ShownReview } from '@/runtime/review-behavior-client'
import { useFileOwnerRuntimeTarget } from '@/runtime/use-worktree-runtime-target'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '../../../../../../shared/git-diff-compare-types'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { getCombinedDiffFileTreeSectionKey } from '../resolve-changes/combined-diff-section-identity'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'

export type CitedSection = { sectionKey: string; passages: CitedPassages }

/** What a combined diff compares. Uncommitted files have no versions, which the host then explains. */
function reviewOf(
  target: RuntimeClientTarget,
  workspaceId: string,
  branch: CombinedDiffEntrySet['branchCompare'],
  commit: CombinedDiffEntrySet['commitCompare']
): ShownReview {
  const place = { member: { workspaceId }, provider: 'git' } as const
  if (branch?.baseOid && branch.headOid) {
    const { baseRef, compareRef, baseOid, headOid } = branch
    return {
      target,
      subject: JSON.stringify([workspaceId, 'branch', baseRef, compareRef]),
      versions: { ...place, comparison: { mode: 'merge-base', base: baseOid, head: headOid } },
      refs: { base: baseRef, head: compareRef }
    }
  }
  if (commit) {
    const { commitOid, parentOid } = commit
    return {
      target,
      subject: JSON.stringify([workspaceId, 'commit', commitOid]),
      versions: {
        ...place,
        comparison: { mode: 'direct', base: parentOid ?? null, head: commitOid }
      }
    }
  }
  return {
    target,
    subject: JSON.stringify([workspaceId, 'uncommitted']),
    versions: { ...place, comparison: { mode: 'unpinned' } }
  }
}

/** The behavioral changes of a combined diff, and the lines of it that one of them cites. */
export function useCombinedDiffBehavior({
  branchSummary,
  entrySet,
  file,
  onNavigate
}: {
  branchSummary: GitBranchCompareSummary | null | undefined
  entrySet: CombinedDiffEntrySet
  file: OpenFile
  onNavigate: (entry: GitBranchChangeEntry) => void
}): {
  behavior: ReviewBehavior | null
  cited: CitedSection | null
  toggle: ReturnType<typeof useBehaviorDisclosure>['toggle']
  column: Omit<ReviewBehaviorListProps, 'behavior'> & { onClose: () => void }
} {
  const openAllDiffs = useAppStore((s) => s.openAllDiffs)
  const openBranchAllDiffs = useAppStore((s) => s.openBranchAllDiffs)
  const target = useFileOwnerRuntimeTarget(file.worktreeId, file.runtimeEnvironmentId)
  const { isAllMode, isBranchMode, isCommitMode, treeMode } = entrySet
  const branch = isAllMode || isBranchMode ? entrySet.branchCompare : null
  const commit = isCommitMode ? entrySet.commitCompare : null
  const review = useMemo(
    () => target && reviewOf(target, file.worktreeId, branch, commit),
    [branch, commit, file.worktreeId, target]
  )
  const live = branchSummary?.status === 'ready' ? branchSummary : null
  const behavior = useReviewBehavior(review, `${live?.baseOid ?? ''}:${live?.headOid ?? ''}`)
  const { toggle, close } = useBehaviorDisclosure(behavior)
  const [cited, setCited] = useState<(CitedSection & { versions: string }) | null>(null)
  const files = isCommitMode ? entrySet.commitEntries : entrySet.renderableBranchEntries

  const onShowInDiff = (passages: CitedPassages): void => {
    const entry = files.find(({ path }) => path === passages.path)
    if (!entry || !behavior) {
      passages.onMissing()
      return
    }
    setCited({
      sectionKey: getCombinedDiffFileTreeSectionKey(treeMode, entry),
      passages,
      versions: behavior.key
    })
    onNavigate(entry)
  }
  const isLatest =
    !branch || !live || (live.baseOid === branch.baseOid && live.headOid === branch.headOid)
  const openLatest = (): void => {
    if (isAllMode) {
      openAllDiffs(file.worktreeId, file.filePath, file.combinedAlternate)
    } else if (live) {
      openBranchAllDiffs(file.worktreeId, file.filePath, live, file.combinedAlternate)
    }
  }
  return {
    behavior,
    cited: behavior?.open && cited?.versions === behavior.key ? cited : null,
    toggle,
    column: {
      files,
      onShowInDiff,
      onClose: close,
      ...(isLatest ? {} : { onOpenLatest: openLatest }),
      ...(isAllMode && entrySet.uncommittedEntries.length > 0
        ? {
            notes: [
              translate(
                'components.behaviorReview.review.committedOnly',
                'Uncommitted changes aren’t included.'
              )
            ]
          }
        : {})
    }
  }
}

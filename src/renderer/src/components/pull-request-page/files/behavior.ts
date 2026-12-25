import { useMemo, useState } from 'react'
import type { ReviewBehaviorListProps } from '@/components/behavior-review/ReviewBehaviorList'
import { useBehaviorDisclosure } from '@/components/behavior-review/use-behavior-disclosure'
import { useHostedReviewBehavior } from '@/components/behavior-review/use-hosted-review-behavior'
import type { ReviewBehavior } from '@/components/behavior-review/use-review-behavior'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import type { PRFilesCombinedDiffViewerProps } from '@/components/github/pr-file-diff-mapping'
import {
  getGitHubRepoRoutingTarget,
  getGitHubRuntimeRepoId
} from '@/lib/github-source-runtime-context'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/runtime-client-target'
import { useAppStore } from '@/store'
import type { GitBranchChangeEntry } from '../../../../../shared/git-diff-compare-types'

/** The behavioral changes of a pull request, and the lines of its diff that one of them cites. */
export function usePRFilesBehavior({
  entries,
  repoId,
  sourceContext,
  prNumber,
  headSha,
  baseSha,
  onNavigate
}: Pick<
  PRFilesCombinedDiffViewerProps,
  'repoId' | 'sourceContext' | 'prNumber' | 'headSha' | 'baseSha'
> & {
  entries: readonly GitBranchChangeEntry[]
  onNavigate: (entry: GitBranchChangeEntry) => void
}): {
  behavior: ReviewBehavior | null
  cited: CitedPassages | null
  toggle: ReturnType<typeof useBehaviorDisclosure>['toggle']
  column: Omit<ReviewBehaviorListProps, 'behavior'> & { onClose: () => void }
} {
  // An id and not the target, which would be a new object for every change in the store.
  const environmentId = useAppStore((state) =>
    runtimeTargetEnvironmentId(getGitHubRepoRoutingTarget(state, repoId, sourceContext))
  )
  const behavior = useHostedReviewBehavior({
    target: useMemo(() => runtimeTargetForOwnerEnvironment(environmentId), [environmentId]),
    provider: 'github',
    repoId: getGitHubRuntimeRepoId(sourceContext, repoId),
    number: prNumber,
    baseSha,
    headSha
  })
  const { toggle, close } = useBehaviorDisclosure(behavior)
  const [shown, setShown] = useState<{ versions: string; cited: CitedPassages } | null>(null)
  const comparedBase = behavior?.state?.pinned?.base.commit
  return {
    behavior,
    cited: behavior?.open && shown?.versions === behavior.key ? shown.cited : null,
    toggle,
    column: {
      files: entries,
      // The viewer has the old text from the tip of the base branch, which can be ahead of the
      // commit that this pull request left it at.
      holds: ({ side }) => side === 'after' || comparedBase === baseSha?.toLowerCase(),
      onShowInDiff: (cited) => {
        const entry = entries.find(({ path }) => path === cited.path)
        if (!entry || !behavior) {
          cited.onMissing()
          return
        }
        setShown({ versions: behavior.key, cited })
        onNavigate(entry)
      },
      onClose: close
    }
  }
}

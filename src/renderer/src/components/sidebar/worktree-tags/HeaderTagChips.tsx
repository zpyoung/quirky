import React, { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../shared/repo-types'
import { matchingTags } from '../../../../../shared/worktree-tags/inherited-tags'
import { selectProjectCheckouts } from './project-checkouts'
import { WorktreeCardTagChips } from './WorktreeCardTagChips'

const NO_TAGS: readonly string[] = []

/** The tags a project holds itself on any of its hosts; its worktrees inherit them. */
export function ProjectHeaderTagChips({ repo }: { repo: Repo }): React.JSX.Element | null {
  const checkouts = useAppStore((state) => selectProjectCheckouts(state, repo))
  const names = useMemo(
    () =>
      checkouts.reduce<readonly string[]>(
        (merged, checkout) => matchingTags(merged, checkout.tags) ?? merged,
        NO_TAGS
      ),
    [checkouts]
  )
  return names.length > 0 ? <WorktreeCardTagChips tagNames={names} /> : null
}

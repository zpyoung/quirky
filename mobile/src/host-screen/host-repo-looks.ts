import { useState } from 'react'
import { areStructurallyEqual } from '../worktree/structural-equality'
import type { SectionRepo } from '../worktree/workspace-list-types'
import { sectionRepoColor } from '../worktree/workspace-filter-repos'
import { readMobileRepoIcon, type MobileHostRepoIcon } from './host-screen-reply-schema'

/** The colour and icon a repo's header and rows draw. */
export type RepoLook = { color: string; icon: MobileHostRepoIcon | null }

/** Decoded once per catalog, so a row's props keep their identity across polls. */
function buildRepoLookById(
  repoById: ReadonlyMap<string, SectionRepo>
): Map<string, RepoLook> {
  return new Map(
    [...repoById].map(([id, repo]) => [
      id,
      { color: sectionRepoColor(repo), icon: readMobileRepoIcon(repo.repoIcon) }
    ])
  )
}

export function useRepoLookById(
  repoById: ReadonlyMap<string, SectionRepo>
): ReadonlyMap<string, RepoLook> {
  const [sampled, setSampled] = useState(() => ({ repoById, looks: buildRepoLookById(repoById) }))
  if (sampled.repoById === repoById) {
    return sampled.looks
  }
  const looks = buildRepoLookById(repoById)
  let same = looks.size === sampled.looks.size
  for (const [id, look] of looks) {
    const previous = sampled.looks.get(id)
    if (previous && areStructurallyEqual(previous, look)) {
      looks.set(id, previous)
    } else {
      same = false
    }
  }
  const next = same ? sampled.looks : looks
  setSampled({ repoById, looks: next })
  return next
}

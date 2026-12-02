import { createContext, useContext } from 'react'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** The worktree keys Auto renders expanded; null when the card layout is not Auto. */
export const AutoCardLayoutContext = createContext<ReadonlySet<string> | null>(null)

/** Whether Auto wants this card compact; undefined leaves the card to the layout setting. */
export function useAutoCardCompact(worktree: Pick<Worktree, 'id' | 'hostId'>): boolean | undefined {
  const expanded = useContext(AutoCardLayoutContext)
  return expanded === null ? undefined : !expanded.has(getWorktreeHostIdentity(worktree))
}

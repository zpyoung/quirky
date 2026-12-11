import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import {
  reviewSidebarWorkspaceRemoval,
  type SidebarRemovalApproval
} from '@/lib/sidebar-removal-review'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeDeleteIdentity } from './worktree-delete-request'

type Result =
  | { status: 'clear'; approvals: ReadonlyMap<string, SidebarRemovalApproval> }
  | { status: 'held' | 'unavailable' | 'checking' }

export function useSidebarRemovalReview(
  open: boolean,
  identities: readonly WorktreeDeleteIdentity[]
): Result {
  const targets = useMemo(() => (open ? { identities } : null), [open, identities])
  const [review, setReview] = useState<{ targets: typeof targets; result: Result }>()
  useEffect(() => {
    if (!targets?.identities.length) {
      return
    }
    let active = true
    void Promise.all(
      targets.identities.map(({ id, hostId }) =>
        reviewSidebarWorkspaceRemoval({ id, executionHostId: hostId ?? null }, useAppStore.getState)
      )
    ).then((results) => {
      if (!active) {
        return
      }
      const approvals = new Map<string, SidebarRemovalApproval>()
      for (const [index, result] of results.entries()) {
        const target = targets.identities[index]
        if (target && result.status === 'clear') {
          approvals.set(composeWorktreeHostIdentity(target.hostId, target.id), result)
        }
      }
      setReview({
        targets,
        result: results.some((result) => result.status === 'held')
          ? { status: 'held' }
          : approvals.size === targets.identities.length
            ? { status: 'clear', approvals }
            : { status: 'unavailable' }
      })
    })
    return () => {
      active = false
    }
  }, [targets])
  return review?.targets === targets && review ? review.result : { status: 'checking' }
}

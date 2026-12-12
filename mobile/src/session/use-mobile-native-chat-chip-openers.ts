import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import type { RpcClient } from '../transport/rpc-client'
import type {
  MobileNativeChatChipOpeners,
  MobileNativeChatCommitChipDestination
} from './mobile-native-chat-controller-contract'

/** The verified issue or pull request waiting in the detail sheet. Commits never land
 *  here: they open the review route, which already shows one commit in full. */
export type MobileNativeChatChipDetail =
  | { kind: 'issue'; id: string }
  | { kind: 'pr'; number: number; item: GitHubWorkItemDetails }

/** The scope a detail was opened in; a change of host, workspace or client retires it,
 *  so an answer fetched on one host can never be read as another host's. */
export type MobileNativeChatChipScope = {
  hostId: string
  worktreeId: string
  client: RpcClient | null
}

export function mobileNativeChatChipScopeKey(scope: {
  hostId: string
  worktreeId: string
}): string {
  return `${scope.hostId}\0${scope.worktreeId}`
}

/** The existing review route for one verified commit, on the same host and worktree the
 *  chip was resolved in, carrying the full oid the host resolved the written rev to. */
export function mobileNativeChatReviewHref(args: {
  hostId: string
  worktreeId: string
  commit: MobileNativeChatCommitChipDestination
}): string {
  const query = new URLSearchParams({ commit: args.commit.oid, scope: 'all' })
  return `/h/${encodeURIComponent(args.hostId)}/review/${encodeURIComponent(args.worktreeId)}?${query.toString()}`
}

/**
 * Stable per-scope openers for verified native-chat prose chips. Issues and explicit
 * pull requests open their verified detail in a sheet; commits push the review route.
 * The openers object keeps its identity while host and worktree stand, so the
 * controller's chip assets are not rebuilt per render, and changes with the scope so
 * stale assets are rebuilt against the new host.
 */
export function useMobileNativeChatChipOpeners(args: {
  hostId: string
  worktreeId: string
  client: RpcClient | null
  openReview: (href: string) => void
}): {
  openers: MobileNativeChatChipOpeners
  detail: MobileNativeChatChipDetail | null
  closeDetail: () => void
  scopeKey: string
} {
  const { hostId, worktreeId, client } = args
  const [detail, setDetail] = useState<MobileNativeChatChipDetail | null>(null)
  const openReviewRef = useRef(args.openReview)
  openReviewRef.current = args.openReview
  const scopeRef = useRef<MobileNativeChatChipScope>({ hostId, worktreeId, client })
  useEffect(() => {
    const previous = scopeRef.current
    scopeRef.current = { hostId, worktreeId, client }
    if (
      previous.hostId !== hostId ||
      previous.worktreeId !== worktreeId ||
      previous.client !== client
    ) {
      setDetail(null)
    }
  }, [hostId, worktreeId, client])

  const openers = useMemo<MobileNativeChatChipOpeners>(
    () => ({
      issue: (destination) => setDetail({ kind: 'issue', id: destination.id }),
      pr: (destination) =>
        setDetail({ kind: 'pr', number: destination.number, item: destination.item }),
      commit: (destination) =>
        openReviewRef.current(
          mobileNativeChatReviewHref({ hostId, worktreeId, commit: destination })
        )
    }),
    [hostId, worktreeId]
  )
  const closeDetail = useCallback(() => setDetail(null), [])

  return {
    openers,
    detail,
    closeDetail,
    scopeKey: mobileNativeChatChipScopeKey({ hostId, worktreeId })
  }
}

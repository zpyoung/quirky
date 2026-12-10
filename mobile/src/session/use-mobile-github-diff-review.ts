import { useMemo, useRef, useState } from 'react'
import type { PRInfo } from '../../../src/shared/github/pull-request-types'
import { normalizePRHeadSha } from '../../../src/shared/github/pull-request-head-sha'
import {
  groupPRComments,
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../src/shared/pr-comment-groups'
import type { RpcClient } from '../transport/rpc-client'
import { githubPullRequestFileViewedWrite } from '../tasks/mobile-task-item-state-operations'
import { githubPrRequestParams } from './github-pr-repo-slug'
import { useMobilePrCommentActions } from './use-mobile-pr-comment-actions'
import type { PrSidebarState } from './mobile-pr-sidebar-state'
import type { ReviewScreenState } from './mobile-diff-review-screen-model'
import type { MobileDiffReviewQueueItem } from './mobile-diff-review-queue'
import type { ConnectionState } from '../transport/types'

export function useMobileGithubDiffReview({
  client,
  connState,
  worktreeId,
  hostId,
  item,
  screen,
  prState,
  reload
}: {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  hostId: string
  item: MobileDiffReviewQueueItem | null
  screen: ReviewScreenState
  prState: PrSidebarState
  reload: () => Promise<void>
}) {
  const data = prState.kind === 'ready' ? prState.data : null
  const pr: PRInfo | null = data?.pr ?? null
  const details = data?.details
  const comparison = screen.kind === 'ready' ? screen.branchCompare?.summary : undefined
  const head = normalizePRHeadSha(pr?.headSha)
  const base = normalizePRHeadSha(details?.baseSha)
  // Local branch contents are only an appropriate GitHub coordinate system for the same PR snapshot.
  const matches =
    !!head &&
    !!base &&
    !!details &&
    item?.scope === 'branch' &&
    !item.commit &&
    details.item.url === pr?.url &&
    head === normalizePRHeadSha(details.headSha) &&
    head === normalizePRHeadSha(comparison?.headOid) &&
    base === normalizePRHeadSha(comparison?.baseOid)
  const file = matches ? details?.files?.find((entry) => entry.path === item?.filePath) : undefined
  const comments = useMobilePrCommentActions({
    client,
    connState,
    worktreeId,
    prNumber: pr?.number ?? 0,
    prRepo: pr?.prRepo,
    refetch: reload
  })
  const threads = useMemo(() => {
    const byLine = new Map<string, PRCommentGroup[]>()
    if (matches && details && item) {
      for (const group of groupPRComments(details.comments)) {
        const root = getPRCommentGroupRoot(group)
        if (root.path !== item.filePath || root.isOutdated || root.line === undefined) {
          continue
        }
        const key = `${root.side === 'LEFT' ? 'old' : 'new'}:${root.line}`
        const list = byLine.get(key)
        if (list) {
          list.push(group)
        } else {
          byLine.set(key, [group])
        }
      }
    }
    return byLine
  }, [details, item, matches])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  async function run(write: () => Promise<void>): Promise<boolean> {
    if (inFlight.current || connState !== 'connected') {
      return false
    }
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await write()
      await reload()
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'GitHub review action failed.')
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  const canPost = (line: number) =>
    !!client &&
    !!head &&
    !!pr &&
    (pr.state === 'open' || pr.state === 'draft') &&
    file?.reviewCommentLineNumbers?.includes(line) === true
  return {
    threads,
    comments,
    error: error ?? comments.error,
    busy,
    canPost,
    outOfDate: item?.scope === 'branch' && !item.commit && !!pr && !!details && !matches,
    viewed:
      details?.pullRequestId && file?.viewerViewedState
        ? file.viewerViewedState === 'VIEWED'
        : undefined,
    draftScope: pr ? `${hostId}\0${pr.url}` : null,
    prRepo: pr?.prRepo ?? null,
    async post(line: number, body: string) {
      if (!client || !pr || !head || !file || !canPost(line) || !body.trim()) {
        return false
      }
      return run(async () => {
        const reply = await client.sendRequest(
          'github.addPRReviewComment',
          githubPrRequestParams(
            'github.addPRReviewComment',
            worktreeId,
            { prNumber: pr.number, commitId: head, path: file.path, line, body: body.trim() },
            { prRepo: pr.prRepo }
          )
        )
        if (!reply.ok) {
          throw new Error(reply.error?.message ?? 'Could not post review comment.')
        }
        const result = reply.result
        if (
          typeof result !== 'object' ||
          result === null ||
          !('ok' in result) ||
          result.ok !== true
        ) {
          throw new Error(
            typeof result === 'object' &&
              result !== null &&
              'error' in result &&
              typeof result.error === 'string'
              ? result.error
              : 'Could not post review comment.'
          )
        }
      })
    },
    async setViewed(viewed: boolean) {
      const pullRequestId = details?.pullRequestId
      if (!client || !file || !pullRequestId) {
        return false
      }
      return run(async () => {
        const reply = await githubPullRequestFileViewedWrite.request(
          client,
          githubPrRequestParams(
            'github.setPRFileViewed',
            worktreeId,
            { pullRequestId, path: file.path, viewed },
            { prRepo: pr?.prRepo }
          )
        )
        if (githubPullRequestFileViewedWrite.interpret(reply) !== true) {
          throw new Error('Could not sync viewed state with GitHub.')
        }
      })
    }
  }
}

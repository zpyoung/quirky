import { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import type { RpcClient } from '../transport/rpc-client'
import type { HostedReviewInfo } from '../../../src/shared/hosted-review'
import { fetchHostedReviewForBranch } from '../session/github-pr-rpc'
import { worktreeSummaryRead } from './mobile-worktree-metadata-operations'
import { gitlabItemDetailRead } from '../tasks/mobile-task-item-detail-operations'
import type { MobileGitLabWorkItemDetails } from '../tasks/task-item-detail-reply-schema'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { colors, spacing } from '../theme/mobile-theme'
import {
  MobileHostedReviewFiles,
  MobileReviewFileNotice,
  MobileReviewPatch
} from './MobileHostedReviewFiles'
import { mobileRepoSelectorFromWorktreeId } from './mobile-hosted-review-service'
import { openMobilePrUrl } from '../components/mobile-pr-url'

type Review = { info: HostedReviewInfo; details: MobileGitLabWorkItemDetails | null }

export function MobileGitLabReviewFiles({
  client,
  worktreeId,
  branch,
  head,
  refresh
}: {
  client: RpcClient | null
  worktreeId: string
  branch: string
  head: string | null
  refresh: number
}) {
  useMobileColorScheme()
  const [review, setReview] = useState<Review | null>(null)
  const [error, setError] = useState('')
  const [settled, setSettled] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    setSettled(false)
    setError('')
    const load = async () => {
      const summaryReply = await worktreeSummaryRead
        .request(client, { worktree: `id:${worktreeId}` })
        .catch(() => null)
      const summary = summaryReply && worktreeSummaryRead.interpret(summaryReply)
      const linkedGitLabMR = summary && summary.accepted ? summary.value?.linkedGitLabMR : undefined
      const lookup = await fetchHostedReviewForBranch(client, worktreeId, {
        branch,
        linkedGitLabMR,
        currentHeadOid: head ?? undefined,
        force: retry > 0 || refresh > 0
      })
      if (!live) {
        return
      }
      if (!lookup.ok) {
        throw new Error(lookup.error)
      }
      if (!lookup.result || lookup.result.provider !== 'gitlab') {
        setReview(null)
        return
      }
      const info = lookup.result
      setReview({ info, details: null })
      const reply = await gitlabItemDetailRead.request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        iid: info.number,
        type: 'mr',
        ...(info.gitlabProject ? { projectRef: info.gitlabProject } : {}),
        includeReviewDetails: true
      })
      const details = gitlabItemDetailRead.interpret(reply)
      if (details?.item?.url !== info.url || (info.headSha && details?.headSha !== info.headSha)) {
        throw new Error('The merge request changed. Reload the review to see current files.')
      }
      if (live) {
        setReview({ info, details })
      }
    }
    void load()
      .catch((reason: unknown) => {
        if (live) {
          setError(reason instanceof Error ? reason.message : 'Could not load merge request.')
        }
      })
      .finally(() => {
        if (live) {
          setSettled(true)
        }
      })
    return () => {
      live = false
    }
  }, [client, worktreeId, branch, head, refresh, retry])

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.md }}>
      {review ? (
        <View>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`Open merge request ${review.info.number} on GitLab`}
            onPress={() => openMobilePrUrl(review.info.url)}
          >
            <Text style={{ color: colors.textPrimary }}>
              !{review.info.number} {review.info.title}
            </Text>
          </Pressable>
          <Text style={{ color: colors.textSecondary }}>
            {review.info.state} · Checks: {review.info.status}
          </Text>
        </View>
      ) : null}
      {error ? <Text style={{ color: colors.statusRed }}>{error}</Text> : null}
      {review || !settled || error ? (
        <MobileHostedReviewFiles
          key={review?.info.url}
          files={review?.details?.filesUnavailable ? null : review?.details?.files}
          loading={!settled}
          onRetry={() => setRetry((value) => value + 1)}
          renderDiff={(file) =>
            file.diff ? (
              <MobileReviewPatch text={file.diff.slice(0, 28_000)} />
            ) : (
              <MobileReviewFileNotice>Diff unavailable.</MobileReviewFileNotice>
            )
          }
        />
      ) : (
        <MobileReviewFileNotice>No merge request for this branch.</MobileReviewFileNotice>
      )}
    </ScrollView>
  )
}

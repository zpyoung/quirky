import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { GitHubPRFile } from '../../../src/shared/github/pull-request-types'
import { mobileRepoSelectorFromWorktreeId } from './mobile-hosted-review-service'
import {
  MobileHostedReviewFiles,
  MobileReviewFilesSkeleton,
  MobileReviewPatch
} from './MobileHostedReviewFiles'
import type { PrSidebarData } from '../session/mobile-pr-sidebar-state'
import { isPrSidebarDetailsPlaceholder } from '../session/mobile-pr-sidebar-state'
import type { RpcClient } from '../transport/rpc-client'
import { githubPullRequestFileContentsRead } from '../tasks/mobile-task-item-state-operations'
import { buildGitHubPrFileDiffPreview } from '../tasks/github-pr-file-diff'
import { colors } from '../theme/mobile-theme'

export function MobileGithubReviewFiles({
  client,
  worktreeId,
  data,
  onRetry
}: {
  client: RpcClient | null
  worktreeId: string
  data: PrSidebarData
  onRetry: () => void
}) {
  const { pr, details } = data
  const base = details?.baseSha
  const head = details?.headSha
  const matches = !head || !pr.headSha || head === pr.headSha
  const files = details && !isPrSidebarDetailsPlaceholder(details) && matches ? details.files : null
  return (
    <MobileHostedReviewFiles
      key={`${worktreeId}:${pr.url}:${base}:${head}`}
      files={files}
      loading={!details}
      onRetry={onRetry}
      renderDiff={(file) =>
        client && base && head ? (
          <GithubReviewFileDiff
            key={file.path}
            client={client}
            worktreeId={worktreeId}
            file={file}
            pr={pr}
            head={head}
            base={base}
          />
        ) : (
          <Text style={{ color: colors.textSecondary }}>File revision unavailable.</Text>
        )
      }
    />
  )
}

function GithubReviewFileDiff({
  client,
  worktreeId,
  file,
  pr,
  head,
  base
}: {
  client: RpcClient
  worktreeId: string
  file: GitHubPRFile
  pr: PrSidebarData['pr']
  head: string
  base: string
}) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<
    | { kind: 'text'; text: string }
    | { kind: 'binary' }
    | { kind: 'large' }
    | { kind: 'error' }
    | null
  >(null)
  useEffect(() => {
    let stale = false
    void githubPullRequestFileContentsRead
      .request(client, {
        repo: mobileRepoSelectorFromWorktreeId(worktreeId),
        prNumber: pr.number,
        ...(pr.prRepo ? { prRepo: pr.prRepo } : {}),
        path: file.path,
        oldPath: file.oldPath,
        status: file.status,
        headSha: head,
        baseSha: base
      })
      .then((reply) => {
        if (stale) {
          return
        }
        const contents = githubPullRequestFileContentsRead.interpret(reply)
        if (contents.originalIsBinary || contents.modifiedIsBinary) {
          setResult({ kind: 'binary' })
          return
        }
        if (contents.originalTooLarge || contents.modifiedTooLarge) {
          setResult({ kind: 'large' })
          return
        }
        if (
          (contents.original === undefined && file.status !== 'added') ||
          (contents.modified === undefined && file.status !== 'removed')
        ) {
          setResult({ kind: 'error' })
          return
        }
        const { lines, totalLineCount } = buildGitHubPrFileDiffPreview(
          contents.original,
          contents.modified,
          200
        )
        const text = lines
          .map(
            ({ kind, text }) => `${kind === 'added' ? '+' : kind === 'removed' ? '-' : ' '}${text}`
          )
          .join('\n')
        setResult({
          kind: 'text',
          text:
            totalLineCount > lines.length
              ? `${text}\n… ${totalLineCount - lines.length} more lines`
              : text
        })
      })
      .catch(() => {
        if (!stale) {
          setResult({ kind: 'error' })
        }
      })
    return () => {
      stale = true
    }
  }, [
    client,
    worktreeId,
    file.path,
    file.oldPath,
    file.status,
    pr.number,
    pr.prRepo,
    head,
    base,
    attempt
  ])
  if (!result) {
    return <MobileReviewFilesSkeleton label="Loading file diff" />
  }
  if (result.kind === 'text') {
    return <MobileReviewPatch text={result.text} />
  }
  if (result.kind === 'binary') {
    return <Text style={{ color: colors.textSecondary }}>Binary file.</Text>
  }
  if (result.kind === 'large') {
    return <Text style={{ color: colors.textSecondary }}>This file is too large to preview.</Text>
  }
  return (
    <View>
      <Text style={{ color: colors.textSecondary }}>Could not load the file diff.</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          setResult(null)
          setAttempt((n) => n + 1)
        }}
      >
        <Text style={{ color: colors.accent }}>Retry diff</Text>
      </Pressable>
    </View>
  )
}

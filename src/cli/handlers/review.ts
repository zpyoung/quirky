import type { HostedReviewCheckSnapshot } from '../../shared/fork-hosted-review-sitter/types'
import type { RuntimeWorktreeRecord } from '../../shared/runtime-types'
import {
  HOSTED_REVIEW_FAILURE_MAX_LINES,
  type HostedReviewAbsentReason,
  type HostedReviewChecksResult,
  type HostedReviewFailuresResult,
  type HostedReviewMergePreview,
  type HostedReviewMergeResult,
  type HostedReviewShowResult
} from '../../shared/rpc-contract/hosted-review-verb-params'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { hostFilterMatchesHostId, resolveHostFlagTarget } from '../execution-host-flag'
import { getOptionalStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime-client'
import { getOptionalWorktreeSelector, resolveCurrentWorktreeSelector } from '../selectors'

type ReviewMethod =
  | 'hostedReview.show'
  | 'hostedReview.checks'
  | 'hostedReview.failures'
  | 'hostedReview.merge'

const MERGE_METHODS = ['merge', 'squash', 'rebase'] as const
type MergeMethod = (typeof MERGE_METHODS)[number]

// Why: hosts from before the review verbs return a bare method_not_found, which reads as a Quirky bug.
async function callReview<TResult>(
  client: HandlerContext['client'],
  method: ReviewMethod,
  params: Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host cannot read or merge reviews yet. Update Quirky on that host and try again.'
      )
    }
    throw error
  }
}

async function resolveReviewWorktree(context: HandlerContext): Promise<string> {
  const { flags, cwd, client } = context
  const worktree =
    (await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)) ??
    (await resolveCurrentWorktreeSelector(cwd, client))
  const host = await resolveHostFlagTarget(flags, client)
  // a runtime host already picked the connection; local and ssh hosts are checked against the row
  if (host && host.kind !== 'runtime') {
    const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree
    })
    if (!hostFilterMatchesHostId(host, shown.result.worktree.hostId)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Worktree ${worktree} is not on --host ${host.id}.`
      )
    }
  }
  return worktree
}

function parseMaxLines(flags: Map<string, string | boolean>): number | undefined {
  const raw = getOptionalStringFlag(flags, 'max-lines')
  if (raw === undefined) {
    return undefined
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > HOSTED_REVIEW_FAILURE_MAX_LINES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--max-lines must be a whole number from 1 to ${HOSTED_REVIEW_FAILURE_MAX_LINES}.`
    )
  }
  return value
}

function parseMergeMethod(flags: Map<string, string | boolean>): MergeMethod | undefined {
  const raw = getOptionalStringFlag(flags, 'method')
  if (raw === undefined) {
    return undefined
  }
  const method = MERGE_METHODS.find((candidate) => candidate === raw.toLowerCase())
  if (!method) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unknown merge method "${raw}". Use one of: ${MERGE_METHODS.join(', ')}.`
    )
  }
  return method
}

const ABSENT_TEXT: Record<HostedReviewAbsentReason, string> = {
  folder: 'No review: this is a folder workspace, not a Git worktree.',
  'no-branch': 'No review: the worktree has no attached branch (detached HEAD).',
  'no-review': 'No review: no open pull or merge request for this branch.'
}

function formatAbsent(reason: HostedReviewAbsentReason): string {
  return ABSENT_TEXT[reason] ?? `No review: ${reason}`
}

function formatReadiness(readiness: { verdict: string; blockers: readonly string[] }): string {
  return readiness.blockers.length > 0
    ? `${readiness.verdict} (${readiness.blockers.join(', ')})`
    : readiness.verdict
}

function formatChecks(checks: readonly HostedReviewCheckSnapshot[]): string[] {
  return checks.map(
    (check) => `${check.state}\t${check.required ? 'required' : 'optional'}\t${check.name}`
  )
}

function formatShow(result: HostedReviewShowResult): string {
  if (result.review === null) {
    return formatAbsent(result.reason)
  }
  const review = result.review
  const failed = review.checks.filter((check) => check.state === 'failed').length
  const pending = review.checks.filter((check) => check.state === 'pending').length
  return [
    `${review.provider === 'gitlab' ? 'MR !' : 'PR #'}${review.reviewNumber}\t${review.lifecycle}${review.draft ? ' (draft)' : ''}`,
    `url\t${review.url}`,
    `head\t${review.headSha}`,
    `merge\t${formatReadiness(review.providerReadiness)}`,
    `checks\t${review.checks.length} total, ${failed} failed, ${pending} pending${review.checksComplete ? '' : ' (incomplete)'}`,
    `conflicts\t${review.conflicts}${review.behindBase ? ', behind base' : ''}`
  ].join('\n')
}

function formatChecksResult(result: HostedReviewChecksResult): string {
  if ('review' in result) {
    return formatAbsent(result.reason)
  }
  return [
    `head\t${result.headSha}`,
    `merge\t${formatReadiness(result.readiness)}${result.checksComplete ? '' : ' (checks incomplete)'}`,
    ...(result.checks.length > 0 ? formatChecks(result.checks) : ['No checks.'])
  ].join('\n')
}

function formatFailures(result: HostedReviewFailuresResult): string {
  if ('review' in result) {
    return formatAbsent(result.reason)
  }
  if (result.jobs.length === 0) {
    return `No failing jobs on ${result.headSha}.`
  }
  return result.jobs
    .map((job) =>
      [
        `== ${job.name}${job.url ? `\t${job.url}` : ''}`,
        job.logTail ?? `(log ${job.logState === 'available' ? 'empty' : job.logState})`
      ].join('\n')
    )
    .join('\n\n')
}

function formatPreview(preview: HostedReviewMergePreview): string {
  return [
    `${preview.action}\t${preview.provider === 'gitlab' ? 'MR !' : 'PR #'}${preview.reviewNumber}${preview.draft ? ' (draft)' : ''}\t${preview.url}`,
    `head\t${preview.headSha}`,
    `method\t${preview.mergeMethod ?? 'repository default'}`,
    `merge\t${formatReadiness(preview.readiness)}${preview.checksComplete ? '' : ' (checks incomplete)'}`
  ].join('\n')
}

function formatMerge(result: HostedReviewMergeResult): string {
  if ('review' in result) {
    return formatAbsent(result.reason)
  }
  switch (result.status) {
    case 'already-enqueued':
      return 'Already in the merge queue.'
    case 'needs_confirmation':
      return formatPreview(result.preview)
    case 'done':
      return `${result.preview.action === 'enqueue' ? 'enqueued' : 'merged'}\t${result.preview.url}`
  }
}

export const REVIEW_HANDLERS: Record<string, CommandHandler> = {
  'review show': async (context) => {
    const worktree = await resolveReviewWorktree(context)
    const result = await callReview<HostedReviewShowResult>(context.client, 'hostedReview.show', {
      worktree
    })
    printResult(result, context.json, formatShow)
  },
  'review checks': async (context) => {
    const worktree = await resolveReviewWorktree(context)
    const result = await callReview<HostedReviewChecksResult>(
      context.client,
      'hostedReview.checks',
      { worktree }
    )
    printResult(result, context.json, formatChecksResult)
  },
  'review failures': async (context) => {
    const maxLines = parseMaxLines(context.flags)
    const worktree = await resolveReviewWorktree(context)
    const result = await callReview<HostedReviewFailuresResult>(
      context.client,
      'hostedReview.failures',
      { worktree, ...(maxLines !== undefined ? { maxLines } : {}) }
    )
    printResult(result, context.json, formatFailures)
  },
  'review merge': async (context) => {
    const method = parseMergeMethod(context.flags)
    const confirm = context.flags.has('yes')
    const worktree = await resolveReviewWorktree(context)
    const result = await callReview<HostedReviewMergeResult>(context.client, 'hostedReview.merge', {
      worktree,
      ...(method ? { method } : {}),
      ...(confirm ? { confirm: true } : {})
    })
    const answer = result.result
    if (!('review' in answer) && answer.status === 'needs_confirmation') {
      throw new RuntimeClientError(
        'needs_confirmation',
        `Merging needs --yes.\n${formatPreview(answer.preview)}`,
        { preview: answer.preview }
      )
    }
    printResult(result, context.json, formatMerge)
  }
}

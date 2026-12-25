import { z } from 'zod'
import { findAvatarVerb } from '../../../shared/avatar/avatar-verbs'
import type { PreparedAvatarCall } from '../../../shared/avatar/avatar-verb-definition'
import { prKeyFromUrl } from '../../../shared/bots/bot-pr-events'
import type { GitHubPRMergeMethod, PRInfo } from '../../../shared/github/pull-request-types'
import {
  HostedReviewMergeExpectation,
  type HostedReviewMergePin
} from '../../../shared/rpc-contract/hosted-review-verb-params'
import { pinOutsiderMerge } from '../../avatar/avatar-gate-merge'
import type { AvatarGateServices, CallFrame } from '../../avatar/avatar-gate-services'
import { isSameCommit } from '../bot-commit-identity'
import type { ResolvedBotPR } from './bot-pr-resolve'

/** Why a pinned bot merge did not happen. The first three are worth a fresh read and a retry. */
export type BotPRMergeRefusal =
  | 'head-moved'
  | 'mergeability-unknown'
  | 'action-changed'
  | 'review-mismatch'
  | 'checks-not-green'
  | 'conflict'
  | 'draft'
  | 'closed'
  | 'merged'
  | 'provider-error'

export type BotPRMergePin =
  | {
      path: 'worktree'
      call: PreparedAvatarCall
      expected: HostedReviewMergePin
      details: string[]
    }
  | {
      path: 'no-worktree'
      number: number
      headSha: string
      method: GitHubPRMergeMethod
      details: string[]
    }

export type BotPRMergeResult = {
  status: 'merged' | 'enqueued'
  headSha: string
  method: GitHubPRMergeMethod | null
}

/** What a pinned merge needs beyond the gate: a fresh read and the merge for a PR with no worktree. */
export type BotPRMergeDeps = {
  readPR(pr: ResolvedBotPR): Promise<PRInfo | null>
  mergeWithoutWorktree(
    pr: ResolvedBotPR,
    method: GitHubPRMergeMethod,
    headSha: string
  ): Promise<{ ok: true } | { ok: false; error: string; headMoved: boolean }>
}

// mergeReview's refusals when its pin no longer holds; any other failure is the provider's own
const PIN_BROKEN_MESSAGES = [
  'The review you approved is no longer available.',
  'The merge or queue action changed after approval.',
  'The review, commit or merge method changed after approval.'
]

const PINNED_PARAMS = z.looseObject({ expected: HostedReviewMergeExpectation })
const MERGE_DONE = z.looseObject({
  status: z.literal('done'),
  preview: z.looseObject({ action: z.enum(['merge', 'enqueue']) })
})

function refusal(
  svc: AvatarGateServices,
  frame: CallFrame,
  reason: BotPRMergeRefusal,
  message: string,
  detail: Record<string, unknown> = {}
) {
  return svc.refuse(frame, 'avatar_state_changed', message, { reason, ...detail })
}

function headMatches(full: string | undefined | null, named: string | undefined): boolean {
  return named === undefined || (typeof full === 'string' && isSameCommit(full, named))
}

function refuseTerminalState(svc: AvatarGateServices, frame: CallFrame, pr: PRInfo): void {
  if (pr.state === 'draft' || pr.state === 'closed' || pr.state === 'merged') {
    throw refusal(svc, frame, pr.state, `The PR is ${pr.state === 'draft' ? 'a draft' : pr.state}.`)
  }
}

/**
 * Pins a bot's merge to one head commit and the exact action you would approve. A PR on a local
 * worktree is pinned through the provider's own merge preview; a PR with no worktree is pinned to
 * the head of a fresh read and must be open, green and mergeable. A head that differs from the one
 * the bot named refuses `head-moved` before anything merges.
 */
export async function pinBotPRMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  deps: BotPRMergeDeps,
  input: { pr: ResolvedBotPR; headSha?: string; method?: GitHubPRMergeMethod }
): Promise<BotPRMergePin> {
  const fresh = (await deps.readPR(input.pr)) ?? input.pr.pr
  refuseTerminalState(svc, frame, fresh)
  if (!headMatches(fresh.headSha, input.headSha)) {
    throw refusal(svc, frame, 'head-moved', 'The head moved; read the PR again.', {
      headSha: fresh.headSha ?? null
    })
  }
  const worktree = input.pr.worktrees[0]
  if (worktree !== undefined) {
    const verb = findAvatarVerb('hostedReview.merge')
    const prepared =
      verb?.binding === 'rpc'
        ? verb.prepare(
            {
              worktree: worktree.id,
              ...(input.method === undefined ? {} : { method: input.method })
            },
            frame.hostId
          )
        : null
    if (prepared === null || !prepared.ok) {
      throw refusal(svc, frame, 'provider-error', 'The merge could not be prepared.')
    }
    const pinned = await pinOutsiderMerge(svc, frame, prepared.call)
    const { expected } = PINNED_PARAMS.parse(pinned.call.params)
    if (prKeyFromUrl(expected.url) !== input.pr.key) {
      throw refusal(svc, frame, 'review-mismatch', "The worktree's review is a different PR.")
    }
    if (!headMatches(expected.headSha, input.headSha)) {
      throw refusal(svc, frame, 'head-moved', 'The head moved; read the PR again.', {
        headSha: expected.headSha
      })
    }
    return { path: 'worktree', call: pinned.call, expected, details: pinned.details }
  }
  if (fresh.mergeable === 'UNKNOWN') {
    throw refusal(svc, frame, 'mergeability-unknown', 'GitHub is still computing mergeability.')
  }
  if (fresh.mergeable === 'CONFLICTING') {
    throw refusal(svc, frame, 'conflict', 'The PR conflicts with its base.')
  }
  if (fresh.checksStatus !== 'success') {
    throw refusal(svc, frame, 'checks-not-green', "The PR's checks are not green.")
  }
  if (typeof fresh.headSha !== 'string' || fresh.headSha.length === 0) {
    throw refusal(svc, frame, 'head-moved', 'The head commit could not be read.')
  }
  const method = input.method ?? 'squash'
  return {
    path: 'no-worktree',
    number: input.pr.number,
    headSha: fresh.headSha,
    method,
    details: [`Merge ${input.pr.key} at commit ${fresh.headSha}`, `Merge method: ${method}`]
  }
}

/** Whether two pins would merge the same thing: same PR, head, action and method. */
export function samePin(a: BotPRMergePin, b: BotPRMergePin): boolean {
  if (a.path === 'worktree' && b.path === 'worktree') {
    return (
      a.expected.url === b.expected.url &&
      a.expected.headSha === b.expected.headSha &&
      a.expected.action === b.expected.action &&
      a.expected.mergeMethod === b.expected.mergeMethod
    )
  }
  if (a.path === 'no-worktree' && b.path === 'no-worktree') {
    return a.number === b.number && a.headSha === b.headSha && a.method === b.method
  }
  return false
}

/**
 * Runs a pinned merge once. It never retries: a moved head, a changed action or a provider
 * failure goes back to the bot, which reads the PR again. A failure is classified by a fresh read
 * first, so a moved head or a closed PR is named as such whatever the provider said.
 */
export async function runPinnedBotPRMerge(
  svc: AvatarGateServices,
  frame: CallFrame,
  deps: BotPRMergeDeps,
  pr: ResolvedBotPR,
  pin: BotPRMergePin
): Promise<BotPRMergeResult> {
  if (pin.path === 'no-worktree') {
    const merged = await deps.mergeWithoutWorktree(pr, pin.method, pin.headSha)
    if (!merged.ok) {
      throw merged.headMoved
        ? refusal(svc, frame, 'head-moved', 'The head moved; read the PR again.')
        : refusal(svc, frame, 'provider-error', merged.error, { message: merged.error })
    }
    return { status: 'merged', headSha: pin.headSha, method: pin.method }
  }
  let result: unknown
  try {
    result = await svc.deps.rpc.call(frame.hostId, pin.call.method, pin.call.params)
  } catch (error) {
    const fresh = await deps.readPR(pr).catch(() => null)
    if (fresh !== null && fresh.state === 'merged') {
      throw refusal(svc, frame, 'merged', 'The PR is already merged.')
    }
    if (fresh !== null && fresh.state === 'closed') {
      throw refusal(svc, frame, 'closed', 'The PR is closed.')
    }
    if (fresh?.headSha !== undefined && fresh.headSha !== pin.expected.headSha) {
      throw refusal(svc, frame, 'head-moved', 'The head moved; read the PR again.', {
        headSha: fresh.headSha
      })
    }
    const message = error instanceof Error ? error.message : String(error)
    throw PIN_BROKEN_MESSAGES.some((known) => message.includes(known))
      ? refusal(svc, frame, 'action-changed', 'The merge action changed; read the PR again.', {
          message
        })
      : refusal(svc, frame, 'provider-error', message, { message })
  }
  const done = MERGE_DONE.safeParse(result)
  return {
    status: done.success && done.data.preview.action === 'enqueue' ? 'enqueued' : 'merged',
    headSha: pin.expected.headSha,
    method: pin.expected.mergeMethod
  }
}

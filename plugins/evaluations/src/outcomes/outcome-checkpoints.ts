import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { DAY_MS } from '../overview/run-overview'
import type { RunObservations } from '../store/run-observations'
import { factsBySubject, pullRequestOutcome } from './issue-outcomes'
import type { OutcomeLedger } from './outcome-ledger'
import type {
  CheckpointResult,
  OutcomeCheckpoint,
  RecordSourceState,
  TrackedIssue,
  TrackedPullRequest
} from './outcome-rows'
import { attributeWork } from './work-attribution'

const HOUR_MS = 3_600_000
/** The first one records that the issue was done, which is what a later reopening is measured against. */
const CHECKPOINTS = [
  { day: 0, after: HOUR_MS },
  { day: 7, after: 7 * DAY_MS },
  { day: 30, after: 30 * DAY_MS }
]
const MAX_ATTEMPTS = 6
const CHECK_BATCH = 20
const ISSUES_NAMESPACE = 'quirky.issues'
const REVIEW_SOURCE = 'quirky.repository-reviews'

export type Finding<T> = { state: 'found'; value: T } | { state: 'unknown' | 'not-collected' }

/** Where a check looks. Each reads one contract that this plugin was granted. */
export type CheckpointSources = {
  pullRequest(pr: TrackedPullRequest): Promise<Finding<'open' | 'draft' | 'closed' | 'merged'>>
  issue(issue: TrackedIssue): Promise<Finding<string>>
}

const issueStatus = z.object({ status: z.string().min(1).max(32) })

function refusal(error: unknown): RecordSourceState {
  return error instanceof Error && error.message.includes('scope_denied')
    ? 'access_denied'
    : 'unreachable'
}

export function checkpointSources(
  context: Pick<Context, 'requests' | 'repositoryReviews'>,
  projectKey: string,
  recordIssues: (state: RecordSourceState) => void
): CheckpointSources {
  return {
    pullRequest: async ({ key, repoId, branch }) => {
      const identity = /^(github|gitlab):(.+)#(\d+)$/.exec(key)
      if (!repoId || !identity?.[2]) {
        return { state: 'not-collected' }
      }
      try {
        const answer = await context.repositoryReviews.inspect({
          projectKey,
          repoId,
          kind: 'review',
          // Pipelines names a pull request without its branch. The host finds a known one by number.
          branch: branch ?? 'HEAD',
          headCommit: null,
          known: {
            provider: identity[1] === 'gitlab' ? 'gitlab' : 'github',
            repo: identity[2],
            number: Number(identity[3])
          }
        })
        return 'identity' in answer ? { state: 'found', value: answer.state } : { state: 'unknown' }
      } catch (error) {
        // The repository may have left the project, or the branch name may be one the host refuses.
        return { state: refusal(error) === 'access_denied' ? 'not-collected' : 'unknown' }
      }
    },
    issue: async ({ namespace, uid, id }) => {
      if (namespace !== ISSUES_NAMESPACE) {
        return { state: 'not-collected' }
      }
      try {
        const answer = await context.requests.send({
          pluginKey: 'quirky.issues',
          name: 'lookup',
          version: 1,
          projectKey,
          input: uid ? { uid } : { id }
        })
        if (!answer.available) {
          recordIssues(answer.reason)
          return { state: 'not-collected' }
        }
        const found = z.object({ ok: z.literal(true), value: issueStatus }).safeParse(answer.result)
        recordIssues(found.success ? 'ok' : 'unexpected_response')
        return found.success
          ? { state: 'found', value: found.data.value.status }
          : { state: 'unknown' }
      } catch (error) {
        const state = refusal(error)
        recordIssues(state)
        return { state: state === 'access_denied' ? 'not-collected' : 'unknown' }
      }
    }
  }
}

const summarize = (finding: Finding<unknown>): CheckpointResult['issue'] =>
  finding.state === 'found' ? 'checked' : finding.state

/** Looks again at each linked pull request and its issues 7 and 30 days after the merge. */
export async function reconcileOutcomes(input: {
  ledger: OutcomeLedger
  observations: RunObservations
  sources: CheckpointSources
  now: () => number
  deadline: number
}): Promise<void> {
  const { ledger, observations, sources, now } = input
  const isOn = () => ledger.tracking().on && observations.observation(ledger.projectKey).observing
  if (!isOn()) {
    return
  }
  const records = ledger.records()
  const { issuesOfPullRequest } = attributeWork(records, observations.runs(ledger.projectKey))
  const pullRequests = new Map(records.pullRequests.map((pr) => [pr.key, pr]))
  const issues = new Map(records.issues.map((issue) => [issue.key, issue]))

  const facts = factsBySubject(records.observations)
  ledger.write(() => {
    for (const [key] of issuesOfPullRequest) {
      const pr = pullRequests.get(key)
      const { mergedAt } = pullRequestOutcome(key, pr, facts.get(`pull-request\0${key}`) ?? [])
      const from = mergedAt ?? pr?.firstSeenAt
      if (from !== undefined) {
        for (const { day, after } of CHECKPOINTS) {
          ledger.planCheckpoint(key, day, from + after)
        }
      }
    }
  })

  async function check(checkpoint: OutcomeCheckpoint): Promise<void> {
    const pr = pullRequests.get(checkpoint.pullRequestKey)
    if (!pr) {
      return
    }
    ledger.write(() => ledger.startCheckpoint(checkpoint))
    const linked = [...(issuesOfPullRequest.get(pr.key) ?? [])].flatMap((key) => {
      const issue = issues.get(key)
      return issue ? [issue] : []
    })
    const review = await sources.pullRequest(pr)
    const statuses: { issue: TrackedIssue; found: Finding<string> }[] = []
    for (const issue of linked) {
      statuses.push({ issue, found: await sources.issue(issue) })
    }
    const parts = statuses.map(({ found }) => summarize(found))
    const at = now()
    ledger.write(() => {
      if (!isOn()) {
        return
      }
      if (review.state === 'found') {
        ledger.observeState({
          subject: { kind: 'pull-request', key: pr.key },
          fact: 'state',
          value: review.value,
          source: REVIEW_SOURCE,
          evidence: pr.url,
          occurredAt: at,
          recordedAt: at
        })
      }
      for (const { issue, found } of statuses) {
        if (found.state === 'found') {
          ledger.observeState({
            subject: { kind: 'issue', key: issue.key },
            fact: 'issue-status',
            value: found.value,
            source: ISSUES_NAMESPACE,
            evidence: issue.id,
            // A check that a shutdown delayed can't tell when it changed, so it counts from when it was due.
            occurredAt: Math.min(at, checkpoint.dueAt),
            recordedAt: at
          })
        }
      }
      const attempt = checkpoint.attempts + 1
      ledger.finishCheckpoint(checkpoint, {
        result: {
          pullRequest: summarize(review),
          issue: parts.includes('unknown')
            ? 'unknown'
            : parts.includes('checked')
              ? 'checked'
              : 'not-collected'
        },
        at,
        retryAt: attempt >= MAX_ATTEMPTS ? null : at + HOUR_MS * 2 ** (attempt - 1)
      })
    })
  }

  for (const checkpoint of ledger.dueCheckpoints(now(), CHECK_BATCH)) {
    if (Date.now() >= input.deadline) {
      return
    }
    await check(checkpoint)
  }
}

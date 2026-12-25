// Joins units of work to what became of them. Two things are one task only when a record names the
// other: a launch, a link in the outcome ledger that nobody rejected, a pull request that the chat
// itself opened, the chat that asked for a peer or was started fresh, or the key of a benchmark. Never
// a time or a title. A chat that another one delegated to is a part of that one, and never on its own.

import type { StoredLoop } from '../loops/loop-store'
import {
  chargeCost,
  factsBySubject,
  isProblem,
  pullRequestOutcome,
  reopenedAt,
  type Charge,
  type PullRequestOutcome
} from '../outcomes/issue-outcomes'
import type { OutcomeRecords } from '../outcomes/outcome-ledger'
import { isLiveCharge, type ProblemFact } from '../outcomes/outcome-rule'
import { identifyPullRequest } from '../outcomes/pull-request-identity'
import { attributeWork, isLive } from '../outcomes/work-attribution'
import type { ProviderStage } from '../pipeline-run-client'
import type { ObservedRun } from '../store/run-observations'
import type { HeldRecord } from './work-evidence-store'
import { isKnown } from './work-record'
import {
  loopAttempt,
  recordUnit,
  runUnit,
  type UnitAttempt,
  type WorkState,
  type WorkUnit
} from './work-units'

export type Delivery = 'unknown' | 'open' | 'closed' | 'merged' | 'accepted' | 'reverted'
export type TaskReason = WorkUnit['verdict']['reason'] | 'ci-failed' | ProblemFact

export type WorkTask = {
  id: string
  /** Set for a benchmark's task, which is never counted with real work. */
  benchmark: { set: string; arm: string; id: string; repetition: number } | null
  state: WorkState
  reason: TaskReason
  firstPass: boolean | null
  delivery: Delivery
  /** What was found wrong after the work was delivered, also when it was repaired since. */
  escaped: ProblemFact[]
  /** Oldest first. */
  units: WorkUnit[]
  attempts: UnitAttempt[]
  charges: Charge[]
  interventions: number | null
  corrections: number | null
  minutes: number | null
  startedAt: number | null
  /** From the first start to the claim or run that verified it. */
  elapsedMs: number | null
  issues: string[]
  pullRequests: { key: string; url: string | null }[]
  configuration: string | null
}

export type WorkSources = {
  records: readonly HeldRecord[]
  ledger: OutcomeRecords
  runs: readonly ObservedRun[]
  stagesOf: (runId: string) => readonly ProviderStage[]
  /** Those that a person linked to each issue. */
  loopsByIssue: ReadonlyMap<string, readonly StoredLoop[]>
  /** Whether an evaluation started the chat. It is counted and otherwise left out. */
  isOfEvaluation: (record: HeldRecord) => boolean
}

class Joined {
  private readonly parents = new Map<string, string>()

  root(node: string): string {
    const parent = this.parents.get(node)
    if (parent === undefined) {
      this.parents.set(node, node)
      return node
    }
    if (parent === node) {
      return node
    }
    const root = this.root(parent)
    this.parents.set(node, root)
    return root
  }

  join(left: string, right: string): void {
    this.parents.set(this.root(left), this.root(right))
  }
}

const node = {
  record: (id: string) => `record ${id}`,
  run: (id: string) => `run ${id}`,
  issue: (key: string) => `issue ${key}`,
  pullRequest: (key: string) => `pull-request ${key}`
}

export const pullRequestKeys = ({ pullRequests }: Pick<HeldRecord, 'pullRequests'>): string[] =>
  isKnown(pullRequests)
    ? pullRequests.flatMap(({ url }) => identifyPullRequest(url)?.key ?? [])
    : []

const sum = (values: readonly (number | null)[]): number | null =>
  values.some((value) => value === null)
    ? null
    : values.reduce<number>((total, value) => total + (value ?? 0), 0)

export function workTasks({
  records,
  ledger,
  runs,
  stagesOf,
  loopsByIssue,
  isOfEvaluation
}: WorkSources) {
  const attribution = attributeWork(ledger, runs)
  const facts = factsBySubject(ledger.observations)
  const knownPullRequests = new Map(ledger.pullRequests.map((pr) => [pr.key, pr]))
  const chatOf = new Map(records.map((record) => [record.run.sessionId, record]))
  const stages = new Map(runs.map(({ runId }) => [runId, stagesOf(runId)]))
  const chatsOfRun = (runId: string): HeldRecord[] =>
    (stages.get(runId) ?? []).flatMap((stage) =>
      stage.sessions.flatMap(({ sessionId }) => chatOf.get(sessionId) ?? [])
    )
  const liveRuns = runs.filter(isLive)
  const ofExperiment = new Set(
    runs.filter((run) => !isLive(run)).flatMap(({ runId }) => chatsOfRun(runId))
  )
  const ofRun = new Set(liveRuns.flatMap(({ runId }) => chatsOfRun(runId)))
  const specialists = Map.groupBy(records, ({ run }) => run.delegatedBy)
  const specialistsOf = ({ run }: HeldRecord): HeldRecord[] =>
    run.sessionId === null ? [] : (specialists.get(run.sessionId) ?? [])
  const originsOf = ({ run }: HeldRecord): HeldRecord[] =>
    [run.askedBy, run.startedFreshFrom].flatMap((id) => (id && chatOf.get(id)) || [])
  const chats = records.filter(({ run }) => run.delegatedBy === null)
  const apart = new Set(
    chats.filter((record) => ofExperiment.has(record) || isOfEvaluation(record))
  )
  for (let size = -1; size !== apart.size;) {
    size = apart.size
    chats
      .filter((record) => originsOf(record).some((origin) => apart.has(origin)))
      .forEach((record) => apart.add(record))
  }
  const counted = chats.filter((record) => !apart.has(record))

  const joined = new Joined()
  for (const record of counted) {
    const own = node.record(record.id)
    joined.root(own)
    pullRequestKeys(record).forEach((key) => joined.join(own, node.pullRequest(key)))
    originsOf(record).forEach(({ id }) => joined.join(own, node.record(id)))
    if (record.task) {
      const { set, arm, id, repetition } = record.task
      joined.join(own, `benchmark ${JSON.stringify([set, arm, id, repetition])}`)
    }
  }
  const liveIds = new Set(liveRuns.map(({ runId }) => runId))
  for (const { runId, parentRunId } of liveRuns) {
    joined.root(node.run(runId))
    if (parentRunId !== null && liveIds.has(parentRunId)) {
      joined.join(node.run(runId), node.run(parentRunId))
    }
    chatsOfRun(runId)
      .filter((chat) => !apart.has(chat))
      .forEach((chat) => joined.join(node.run(runId), node.record(chat.id)))
    attribution.pullRequestsOfRun
      .get(runId)
      ?.forEach((key) => joined.join(node.run(runId), node.pullRequest(key)))
  }
  for (const [issue, attributed] of attribution.runsOfIssue) {
    attributed
      .filter(isLive)
      .forEach(({ runId }) => joined.join(node.run(runId), node.issue(issue)))
  }
  for (const [pr, issues] of attribution.issuesOfPullRequest) {
    issues.forEach((issue) => joined.join(node.pullRequest(pr), node.issue(issue)))
  }

  const groups = new Map<string, { records: HeldRecord[]; runs: ObservedRun[] }>()
  const groupOf = (name: string) => {
    const root = joined.root(name)
    const group = groups.get(root) ?? { records: [], runs: [] }
    groups.set(root, group)
    return group
  }
  counted.forEach((record) => groupOf(node.record(record.id)).records.push(record))
  liveRuns.forEach((run) => groupOf(node.run(run.runId)).runs.push(run))
  const membersOf = (keys: Iterable<string>, name: (key: string) => string) => {
    const members = new Map<string, string[]>()
    for (const key of new Set(keys)) {
      const root = joined.root(name(key))
      members.set(root, [...(members.get(root) ?? []), key])
    }
    return members
  }
  const issuesOfTask = membersOf(
    ledger.issues.map(({ key }) => key),
    node.issue
  )
  const pullRequestsOfTask = membersOf(
    [...knownPullRequests.keys(), ...counted.flatMap(pullRequestKeys)],
    node.pullRequest
  )

  const tasks = [...groups].map(([root, group]): WorkTask => {
    const issues = issuesOfTask.get(root) ?? []
    const prs = (pullRequestsOfTask.get(root) ?? []).map((key) => ({
      ...pullRequestOutcome(
        key,
        knownPullRequests.get(key),
        facts.get(`pull-request\0${key}`) ?? []
      ),
      facts: facts.get(`pull-request\0${key}`) ?? []
    }))
    const issueFacts = issues.map((key) => facts.get(`issue\0${key}`) ?? [])
    const asked = group.records.filter(({ run }) => run.askedBy !== null)
    const runUnits = group.runs.map((run) =>
      runUnit({
        run,
        stages: stages.get(run.runId) ?? [],
        facts: facts.get(`run\0${run.runId}`) ?? [],
        chats: chatsOfRun(run.runId),
        specialists: chatsOfRun(run.runId).flatMap(specialistsOf)
      })
    )
    const own = group.records.filter((record) => !ofRun.has(record))
    const unitOf = (record: HeldRecord) => recordUnit(record, specialistsOf(record))
    const units = [...runUnits, ...own.filter((record) => !asked.includes(record)).map(unitOf)]
      // A peer that was asked for advice settles nothing, unless nobody else is here.
      .toSorted((left, right) => left.at - right.at || (left.id < right.id ? -1 : 1))
    const helpers = own.filter((record) => asked.includes(record)).map(unitOf)
    const deciding = units.length > 0 ? units : helpers
    const newest = deciding.at(-1)
    const all = [...deciding, ...(deciding === helpers ? [] : helpers)]
    // They worked on it and cost something, but settle nothing: nobody else checked what they did.
    const loops = issues
      .flatMap((key) => loopsByIssue.get(key) ?? [])
      .filter(({ summary }) => summary === null || summary.purpose === 'live')
      .map(loopAttempt)

    const acceptedAt = issueFacts.flatMap((held) =>
      held.filter(({ fact }) => fact === 'delivered').map(({ occurredAt }) => occurredAt)
    )
    const deliveries = [
      ...prs.flatMap(({ mergedAt }) => (mergedAt === null ? [] : [mergedAt])),
      ...acceptedAt
    ]
    const deliveredAt = deliveries.length === 0 ? null : Math.min(...deliveries)
    // A revert is seen even when the merge that it undoes was missed.
    const problems = [...issueFacts.flat(), ...prs.flatMap((pr) => pr.facts)]
      .flatMap(({ fact, occurredAt }) => (isProblem(fact) ? [{ fact, at: occurredAt }] : []))
      .concat(
        issueFacts.flatMap((held) =>
          reopenedAt(held).map((at) => ({ fact: 'reopened' as const, at }))
        )
      )
      .filter(({ at }) => deliveredAt === null || at >= deliveredAt)
      .toSorted((left, right) => left.at - right.at)
    const problem = problems.at(-1)
    // Only work that was verified after the problem was found can have repaired it.
    const isUnrepaired = problem !== undefined && (newest?.verifiedAt ?? 0) <= problem.at
    const isUnordered =
      deciding.length > 1 &&
      deciding.some(
        ({ at, verdict, attempts }) =>
          at === 0 &&
          verdict.state !== newest?.verdict.state &&
          // It never ran, so it can't have been the last word.
          attempts.at(-1)?.end !== 'unavailable'
      )
    const ciFailed =
      own.some(
        ({ pullRequests }) =>
          isKnown(pullRequests) &&
          pullRequests.some(({ checks }) => checks.at(-1)?.verdict === 'failed')
      ) || prs.some(({ checks }) => checks === 'failure')
    const verdict: { state: WorkState; reason: TaskReason } = !newest
      ? { state: 'unknown', reason: 'claims-unknown' }
      : all.some((unit) => unit.verdict.reason === 'conflict')
        ? { state: 'unknown', reason: 'conflict' }
        : isUnrepaired && problem
          ? { state: 'failed', reason: problem.fact }
          : isUnordered
            ? { state: 'unknown', reason: 'order-unknown' }
            : newest.verdict.state === 'verified' && ciFailed
              ? { state: 'unknown', reason: 'ci-failed' }
              : newest.verdict
    const starts = [...all, ...loops].flatMap(({ startedAt }) => startedAt ?? [])
    const startedAt = starts.length === 0 ? null : Math.min(...starts)
    const minutes = issueFacts.flat().filter(({ fact }) => fact === 'human-minutes')
    const verifiedAt = verdict.state === 'verified' ? newest?.verifiedAt : null
    const [benchmark] = group.records.flatMap(({ task }) => task ?? [])
    return {
      id: all.map(({ id }) => id).toSorted()[0] ?? root,
      benchmark: benchmark ?? null,
      ...verdict,
      firstPass: deciding.length + loops.length > 1 ? false : (newest?.firstPass ?? null),
      delivery: deliveryOf(
        prs,
        acceptedAt,
        problems.findLast(({ fact }) => fact === 'reverted')?.at ?? null
      ),
      escaped: [...new Set(problems.map(({ fact }) => fact))],
      units: deciding,
      attempts: [...all.flatMap(({ attempts }) => attempts), ...loops],
      charges: [
        ...[...all, ...loops].flatMap(({ charges }) => charges),
        ...ledger.charges
          .filter(
            ({ issueKey, kind, operationId }) =>
              issues.includes(issueKey) &&
              isLiveCharge(kind) &&
              !ledger.runChargeIds.has(operationId)
          )
          .map((charge) => ({
            id: `operation:${charge.operationId}`,
            at: charge.occurredAt,
            kind: charge.kind,
            cost: chargeCost(charge)
          }))
      ],
      interventions: loops.length > 0 ? null : sum(all.map(({ interventions }) => interventions)),
      corrections: sum(all.map(({ corrections }) => corrections)),
      minutes:
        minutes.length === 0
          ? null
          : minutes.reduce((total, { value }) => total + Number(value), 0),
      startedAt,
      elapsedMs:
        verdict.state !== 'verified'
          ? null
          : benchmark
            ? sum(all.map(({ elapsedMs }) => elapsedMs))
            : verifiedAt && startedAt !== null && verifiedAt >= startedAt
              ? verifiedAt - startedAt
              : null,
      issues,
      pullRequests: prs.map(({ key, url }) => ({ key, url })),
      configuration: newest?.attempts.at(-1)?.configuration ?? null
    }
  })
  return {
    tasks: tasks.toSorted((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0)),
    apart: { chats: apart.size, runs: runs.length - liveRuns.length }
  }
}

/**
 * Without a pull request or a person's word nobody knows whether the work was delivered. Once it was
 * reverted only a later delivery counts, because verifying it again delivers nothing.
 */
function deliveryOf(
  prs: readonly Pick<PullRequestOutcome, 'state' | 'mergedAt'>[],
  acceptedAt: readonly number[],
  revertedAt: number | null
): Delivery {
  const stands = (at: number | null) => revertedAt === null || (at !== null && at > revertedAt)
  if (prs.some(({ state, mergedAt }) => state === 'merged' && stands(mergedAt))) {
    return 'merged'
  }
  if (acceptedAt.some(stands)) {
    return 'accepted'
  }
  if (revertedAt !== null) {
    return 'reverted'
  }
  if (prs.some(({ state }) => state === 'open' || state === 'draft')) {
    return 'open'
  }
  return prs.length > 0 && prs.every(({ state }) => state === 'closed') ? 'closed' : 'unknown'
}

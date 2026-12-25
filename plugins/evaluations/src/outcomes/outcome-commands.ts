import type { Context, PullRequestObservation } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { WithProjectDb } from '../dataset/dataset-commands'
import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { evidenceUrl } from './evidence-url'
import { checkpointSources, reconcileOutcomes } from './outcome-checkpoints'
import { OutcomeCollector } from './outcome-collection'
import { observationId, OutcomeLedger } from './outcome-ledger'
import { VerificationLedger } from '../verification/verification-ledger'
import { stateVerification, verificationActions } from '../verification/verification-statements'
import {
  chargeKindSchema,
  currency,
  outcomeRuleSchema,
  PROBLEM_FACTS,
  RISKS,
  TASK_CLASSES
} from './outcome-rule'
import { identifyPullRequest } from './pull-request-identity'

const MANUAL_SOURCE = 'manual'

const projectKey = z.string().min(1)
const key = z.string().min(1).max(700)
const runId = z.string().min(1).max(128)
const note = z.string().trim().min(1).max(500)
const time = z.number().int().nonnegative()
const operationId = z.string().min(1).max(200)
const amount = z.string().regex(/^\d{1,9}(\.\d{1,6})?$/)

const issueFact = z.enum([
  'delivered',
  'checks-passed',
  'checks-failed',
  'review-passed',
  'review-rejected',
  'abandoned',
  'follow-up-clear',
  ...PROBLEM_FACTS
])
/** What a person's statement is recorded as. */
const ISSUE_FACTS: Record<z.infer<typeof issueFact>, readonly [fact: string, value: string]> = {
  delivered: ['delivered', 'accepted'],
  'checks-passed': ['checks', 'success'],
  'checks-failed': ['checks', 'failure'],
  'review-passed': ['review', 'passed'],
  'review-rejected': ['review', 'failed'],
  abandoned: ['abandoned', 'abandoned'],
  'follow-up-clear': ['follow-up-clear', 'nothing-found'],
  reverted: ['reverted', 'found'],
  reopened: ['reopened', 'found'],
  corrective: ['corrective', 'found'],
  regression: ['regression', 'found']
}
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('track'), on: z.boolean() }),
  z.strictObject({
    projectKey,
    action: z.literal('rule'),
    rule: outcomeRuleSchema,
    /** The version it replaces, so that two people can't overwrite each other unseen. */
    after: z.number().int().nonnegative()
  }),
  z.strictObject({
    projectKey,
    action: z.literal('link-run'),
    runId,
    /** An issue already listed, or the ID of one that isn't. */
    issue: z.string().trim().min(1).max(256),
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('settle-pull-request'),
    pullRequestKey: key,
    issueKey: key,
    decision: z.enum(['confirmed', 'rejected']),
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('pull-request'),
    operationId,
    issueKey: key,
    url: evidenceUrl,
    fact: z.enum(['merged', 'closed']).nullable(),
    occurredAt: time,
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('evidence'),
    operationId,
    issueKey: key,
    fact: issueFact,
    occurredAt: time,
    evidence: evidenceUrl.nullable(),
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('classify'),
    operationId,
    issueKey: key,
    taskClass: z.enum(TASK_CLASSES).nullable(),
    risk: z.enum(RISKS).nullable()
  }),
  z.strictObject({
    projectKey,
    action: z.literal('minutes'),
    operationId,
    issueKey: key,
    minutes: z.number().int().min(1).max(100_000),
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('charge'),
    operationId,
    issueKey: key,
    kind: chargeKindSchema,
    currency: currency.nullable(),
    /** Null when the charge is known but its amount isn't. */
    amount: amount.nullable(),
    occurredAt: time,
    evidence: evidenceUrl.nullable(),
    note
  }),
  z.strictObject({
    projectKey,
    action: z.literal('retract'),
    observationId: z.string().min(1).max(64),
    note
  }),
  ...verificationActions
])
type Act = z.infer<typeof actInput>

function micros(value: string): string {
  const [whole = '0', fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(6, '0')).toString()
}

function open(db: EvaluationsDb, project: string) {
  const observations = new RunObservations(db)
  const ledger = new OutcomeLedger(db, project)
  const verification = new VerificationLedger(db, project)
  return {
    observations,
    ledger,
    verification,
    collector: new OutcomeCollector(ledger, observations, verification, Date.now)
  }
}

/** The issue a person means, by its key or its ID. One that isn't listed yet is added. */
export function issueNamed(
  ledger: OutcomeLedger,
  given: string,
  at: number
): { issueKey: string } | { problem: 'issue_ambiguous'; detail: string } {
  const name = given.toUpperCase()
  const matches = ledger
    .issues()
    .filter((issue) => issue.key === given || issue.id.toUpperCase() === name)
  if (matches.length > 1) {
    return { problem: 'issue_ambiguous', detail: matches.map((issue) => issue.key).join(', ') }
  }
  const issueKey =
    matches[0]?.key ?? ledger.addIssue({ namespace: MANUAL_SOURCE, id: given, uid: null }, at)
  return { issueKey }
}

function linkRun(
  ledger: OutcomeLedger,
  input: Extract<Act, { action: 'link-run' }>,
  by: string,
  at: number
) {
  const named = issueNamed(ledger, input.issue, at)
  if ('problem' in named) {
    return named
  }
  const target = named.issueKey
  const said = { source: MANUAL_SOURCE, evidence: null, by, note: input.note, at }
  for (const link of ledger.links()) {
    if (
      link.kind === 'run-issue' &&
      link.from === input.runId &&
      link.state === 'confirmed' &&
      link.to !== target
    ) {
      ledger.link({ ...said, kind: 'run-issue', from: link.from, to: link.to, state: 'rejected' })
    }
  }
  ledger.link({ ...said, kind: 'run-issue', from: input.runId, to: target, state: 'confirmed' })
  return { issueKey: target }
}

function apply(
  { ledger, observations }: ReturnType<typeof open>,
  input: Exclude<Act, z.infer<(typeof verificationActions)[number]>>,
  by: string,
  at: number
): { problem: string; detail?: string } | { issueKey?: string } {
  if (input.action === 'track') {
    if (input.on && ledger.rules().length === 0) {
      return { problem: 'rule_needed' }
    }
    ledger.setTracking(input.on)
    return {}
  }
  if (input.action === 'rule') {
    const [current] = ledger.rules()
    if ((current?.version ?? 0) !== input.after) {
      return { problem: 'rule_changed' }
    }
    ledger.addRule(input.rule, by, at)
    ledger.setTracking(true)
    return {}
  }
  if (input.action === 'retract') {
    return ledger.retract(input.observationId, by, input.note, at)
      ? {}
      : { problem: 'already_retracted' }
  }
  if (input.action === 'link-run') {
    return observations.run(input.projectKey, input.runId)
      ? linkRun(ledger, input, by, at)
      : { problem: 'run_unknown' }
  }
  const { issueKey } = input
  if (!ledger.issues().some((issue) => issue.key === issueKey)) {
    return { problem: 'issue_unknown' }
  }
  if ('occurredAt' in input && input.occurredAt > at) {
    return { problem: 'in_the_future' }
  }
  const said = { source: MANUAL_SOURCE, by }
  if (input.action === 'settle-pull-request') {
    ledger.link({
      ...said,
      kind: 'pull-request-issue',
      from: input.pullRequestKey,
      to: issueKey,
      state: input.decision,
      evidence: null,
      note: input.note,
      at
    })
    return {}
  }
  const subject = { kind: 'issue' as const, key: issueKey }
  if (input.action === 'classify') {
    for (const [fact, value] of [
      ['task-class', input.taskClass],
      ['risk', input.risk]
    ] as const) {
      if (value !== null) {
        ledger.observe({
          ...said,
          id: observationId(MANUAL_SOURCE, input.operationId, fact),
          subject,
          fact,
          value,
          evidence: null,
          note: null,
          occurredAt: at,
          recordedAt: at
        })
      }
    }
    return {}
  }
  if (input.action === 'charge') {
    const priced = input.amount !== null && input.currency !== null
    ledger.charge({
      ...said,
      operationId: input.operationId,
      issueKey,
      kind: input.kind,
      currency: priced ? input.currency : null,
      micros: input.amount !== null && priced ? micros(input.amount) : null,
      evidence: input.evidence,
      note: input.note,
      occurredAt: input.occurredAt,
      recordedAt: at
    })
    return {}
  }
  const observed = {
    ...said,
    id: observationId(
      MANUAL_SOURCE,
      input.operationId,
      input.action,
      input.action === 'minutes' ? '' : (input.fact ?? '')
    ),
    note: input.note,
    recordedAt: at
  }
  if (input.action === 'minutes') {
    ledger.observe({
      ...observed,
      subject,
      fact: 'human-minutes',
      value: String(input.minutes),
      evidence: null,
      occurredAt: at
    })
    return {}
  }
  if (input.action === 'pull-request') {
    const identity = identifyPullRequest(input.url)
    if (!identity) {
      return { problem: 'not_a_pull_request' }
    }
    const known = { url: input.url, title: null, branch: null, repoId: null }
    ledger.addPullRequest({ key: identity.key, ...known }, at)
    ledger.link({
      ...said,
      kind: 'pull-request-issue',
      from: identity.key,
      to: issueKey,
      state: 'confirmed',
      evidence: input.url,
      note: input.note,
      at
    })
    if (input.fact) {
      ledger.observe({
        ...observed,
        subject: { kind: 'pull-request', key: identity.key },
        fact: 'state',
        value: input.fact,
        evidence: input.url,
        occurredAt: input.occurredAt
      })
    }
    return {}
  }
  const [fact, value] = ISSUE_FACTS[input.fact]
  ledger.observe({
    ...observed,
    subject,
    fact,
    value,
    evidence: input.evidence,
    occurredAt: input.occurredAt
  })
  return {}
}

export async function changeOutcomes(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
) {
  const input = actInput.parse(rawInput)
  const caller = context.invocation
  if (caller?.kind !== 'desktop') {
    throw new Error('scope_denied')
  }
  return withProjectDb(input.projectKey, (db) => {
    const outcomes = open(db, input.projectKey)
    return outcomes.ledger.write(() =>
      input.action === 'judge-objection' ||
      input.action === 'confirm-presence' ||
      input.action === 'decide-eligibility'
        ? stateVerification(db, input, caller.subject, Date.now())
        : apply(outcomes, input, caller.subject, Date.now())
    )
  })
}

/** The 7 and 30 day checks. Only the plugin's job makes them. */
export function reconcileProject(
  context: Context,
  db: EvaluationsDb,
  project: string,
  deadline: number
): Promise<void> {
  const { ledger, observations } = open(db, project)
  return reconcileOutcomes({
    ledger,
    observations,
    sources: checkpointSources(context, project, (state) =>
      ledger.write(() => ledger.recordSource('issue_records', state))
    ),
    now: Date.now,
    deadline
  })
}

export const outcomeCollector = (db: EvaluationsDb, project: string): OutcomeCollector =>
  open(db, project).collector

export async function savePullRequest(
  context: Pick<Context, 'projects'>,
  event: PullRequestObservation,
  withDb: <T>(work: (db: EvaluationsDb) => T | Promise<T>) => Promise<T>
): Promise<void> {
  const { approved, worktrees } = await context.projects.catalog()
  const workspace = worktrees.find(({ id }) => id === event.worktreeId)
  if (approved.includes(event.projectKey) && workspace) {
    await withDb((db) =>
      outcomeCollector(db, event.projectKey).observePullRequest(event, workspace.repoId)
    )
  }
}

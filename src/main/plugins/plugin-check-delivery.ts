import { z } from 'zod'
import { assessCheckResult, type CheckInput } from '../../packages/plugin-sdk/check-results'
import {
  CHECK_SIGNAL,
  checkStatusParams,
  revisionId
} from '../../shared/plugins/plugin-check-contract'
import {
  checkExpectation,
  checkRun,
  checkRunObservation,
  observedCheckResult,
  type CheckRunObservation
} from './plugin-check-identity'
import {
  ACTIVE_TASK,
  checkWakeCutoff,
  closeCheckWait,
  findCheckTask,
  FOUND,
  KEY,
  keyOf,
  MINUTE,
  occurrenceOf,
  OPEN_JOB_WAIT,
  RETAINED,
  runText,
  SAME_KEY,
  selectCheckWaits,
  taskOf,
  WOKEN_JOB_WAIT,
  type CheckWaitRow,
  type Database
} from './plugin-check-waits'
import { depositJobSignal, grantedKey } from './plugin-job-waits'
import type { WorkflowIdentity } from './plugin-workflow-store'

type Digest = (value: unknown) => string

/** Older evidence is read again before it can wake a job. */
const RESULT_FRESH = 5 * MINUTE
const READS_PER_PASS = 4
const DELIVERIES_PER_PASS = 8

const pendingDelivery = z.strictObject({ key: checkStatusParams, workspaceId: z.string() })
export const dueCheckWork = z.strictObject({
  reads: z.array(checkRun),
  deliveries: z.array(pendingDelivery)
})
export type PendingCheckDelivery = z.infer<typeof pendingDelivery>

/** Ends what ran out, then lists the runs to read and the results to check before a wake. */
export function dueCheckWaits(
  db: Database,
  identity: WorkflowIdentity,
  now: number
): z.infer<typeof dueCheckWork> {
  const { scope } = identity
  for (const wait of selectCheckWaits(
    db,
    `c.scope=? AND c.state IN ('following','evidence') AND NOT ${OPEN_JOB_WAIT}`,
    scope
  )) {
    closeCheckWait(db, wait, 'job_cancelled', now)
  }
  for (const wait of selectCheckWaits(
    db,
    `c.scope=? AND ((c.state IN ('following','evidence') AND c.expires<=?)
      OR (c.state='following' AND c.reads<=0))`,
    scope,
    now
  )) {
    closeCheckWait(db, wait, wait.expires <= now ? 'wait_expired' : 'read_budget_spent', now)
  }
  // The provider may have rerun the check while the task was held, so old evidence is read again.
  db.prepare(
    `UPDATE check_waits AS c SET state='following',result=NULL,due=? WHERE c.scope=? AND c.state='evidence'
    AND c.observed<=? AND ${ACTIVE_TASK}`
  ).run(now, scope, now - RESULT_FRESH)
  db.prepare(
    `DELETE FROM check_waits AS c WHERE c.scope=? AND c.state IN ('closed','delivered')
    AND c.settled<=? AND NOT ${WOKEN_JOB_WAIT}`
  ).run(scope, now - RETAINED)
  if (identity.waits) {
    db.prepare(
      `DELETE FROM check_tasks AS c WHERE c.owner=? AND c.updated<=? AND NOT EXISTS(SELECT 1 FROM
      check_waits AS k WHERE k.owner=c.owner AND k.project=c.project AND k.task=c.task)`
    ).run(identity.waits.owner, now - RETAINED)
  }
  const reads = selectCheckWaits(
    db,
    `c.rowid IN (SELECT min(c.rowid) FROM check_waits AS c WHERE c.scope=? AND c.state='following'
      AND c.due<=? AND ${ACTIVE_TASK} GROUP BY c.run ORDER BY min(c.due) LIMIT ${READS_PER_PASS})`,
    scope,
    now
  )
  const deliveries = selectCheckWaits(
    db,
    `c.scope=? AND c.due<=? AND ${ACTIVE_TASK} AND (c.state='evidence' OR (c.state='delivered'
      AND c.verified<=? AND EXISTS(SELECT 1 FROM job_waits AS w JOIN jobs AS j
        ON j.scope=w.scope AND j.id=w.job WHERE ${SAME_KEY('w', 'c')}
        AND w.state='woken' AND j.state='queued'))) ORDER BY c.due LIMIT ${DELIVERIES_PER_PASS}`,
    scope,
    now,
    checkWakeCutoff(now)
  )
  return {
    reads: reads.map((wait) => wait.binding.run),
    deliveries: deliveries.map((wait) => ({
      key: occurrenceOf(wait),
      workspaceId: wait.binding.workspaceId
    }))
  }
}

function judge(wait: CheckWaitRow, observation: CheckRunObservation, now: number) {
  if (observation.state === 'unavailable') {
    return { kind: 'unavailable' as const, reason: observation.reason }
  }
  const { check, checkRunId, attempt } = wait.binding
  const named = observation.checks.filter((seen) => seen.name === check)
  if (named.some((seen) => seen.attempt > attempt)) {
    return { kind: 'closed' as const, reason: 'attempt_superseded' }
  }
  const seen = named.find((candidate) => candidate.id === checkRunId)
  if (!seen) {
    return { kind: 'unavailable' as const, reason: 'check_missing' }
  }
  const result = observedCheckResult(wait.binding, taskOf(wait), seen, now)
  const { applicability, reasons } = assessCheckResult(
    { ...result, status: 'passed' },
    checkExpectation(wait.binding, taskOf(wait))
  )
  if (applicability === 'unavailable') {
    return { kind: 'unavailable' as const, reason: reasons[0] ?? 'result_unknown' }
  }
  if (applicability !== 'applies') {
    return { kind: 'closed' as const, reason: reasons[0] ?? 'result_mismatch' }
  }
  return seen.status === 'pending'
    ? { kind: 'pending' as const }
    : { kind: 'evidence' as const, result }
}

const observeCheckRunParams = z.strictObject({
  run: checkRun,
  observation: checkRunObservation
})

/** Applies one provider read to every wait on that run. Evidence is saved here and never wakes here. */
export function observeCheckRun(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number
) {
  const { run, observation } = observeCheckRunParams.parse(input)
  for (const wait of selectCheckWaits(
    db,
    `c.scope=? AND c.run=? AND c.state IN ('following','evidence') AND ${ACTIVE_TASK}`,
    identity.scope,
    runText(run)
  )) {
    const verdict = judge(wait, observation, now)
    if (verdict.kind === 'closed') {
      closeCheckWait(db, wait, verdict.reason, now)
      continue
    }
    if (wait.state === 'evidence') {
      continue
    }
    // A read made for a newer wait costs this one nothing, unless this one was due as well.
    const due = wait.due <= now
    if (verdict.kind === 'unavailable' && !due) {
      continue
    }
    const failures = verdict.kind === 'unavailable' ? wait.failures + 1 : 0
    const pause =
      verdict.kind === 'unavailable'
        ? Math.min(15 * MINUTE, 30_000 * 2 ** Math.min(failures, 5))
        : Math.min(5 * MINUTE, Math.max(30_000, (now - wait.opened) / 10))
    db.prepare(
      `UPDATE check_waits SET state=?,reason=?,result=?,observed=?,reads=reads-?,failures=?,due=? WHERE ${KEY}`
    ).run(
      verdict.kind === 'evidence' ? 'evidence' : 'following',
      verdict.kind === 'unavailable' ? verdict.reason : null,
      verdict.kind === 'evidence' ? JSON.stringify(verdict.result) : null,
      now,
      due ? 1 : 0,
      failures,
      verdict.kind === 'evidence' ? now : Math.floor(now + pause),
      ...keyOf(wait)
    )
  }
}

const deliverCheckWaitParams = z.strictObject({
  key: checkStatusParams,
  workspace: z.discriminatedUnion('state', [
    z.strictObject({
      state: z.literal('git'),
      head: revisionId,
      clean: z.boolean(),
      /** The branch head on the remote; null when the remote has no such branch. */
      published: revisionId.nullable()
    }),
    z.strictObject({ state: z.literal('unavailable'), reason: z.string() })
  ])
})
export type CheckWorkspaceState = z.infer<typeof deliverCheckWaitParams>['workspace']

/** The only path from evidence to a wake. Every reason to refuse is read again in this transaction. */
export function deliverCheckWait(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number,
  digest: Digest
): { state: 'held' | 'woken' | 'closed' } {
  const { key, workspace } = deliverCheckWaitParams.parse(input)
  const wait = selectCheckWaits(
    db,
    `${FOUND} AND c.scope=? AND c.state IN ('evidence','delivered')`,
    ...grantedKey(identity, key),
    identity.scope
  )[0]
  const task = wait && findCheckTask(db, wait.owner, wait.project, wait.task)
  if (!wait || !task || task.state !== 'active') {
    return { state: 'held' }
  }
  const close = (reason: string) => {
    closeCheckWait(db, wait, reason, now)
    return { state: 'closed' as const }
  }
  if (wait.expires <= now) {
    return close('wait_expired')
  }
  if (workspace.state === 'unavailable') {
    db.prepare(`UPDATE check_waits SET reason=?,due=? WHERE ${KEY}`).run(
      workspace.reason,
      now + 30_000,
      ...keyOf(wait)
    )
    return { state: 'held' }
  }
  if (workspace.published && workspace.published !== wait.binding.revision) {
    return close('published_revision_changed')
  }
  const workspaceInput: CheckInput = workspace.clean
    ? { kind: 'git-worktree', base: null, head: workspace.head, changes: 'clean' }
    : { kind: 'unavailable', reason: 'uncommitted_changes' }
  const current = checkExpectation(
    wait.binding,
    { id: wait.task, generation: task.generation },
    workspaceInput
  )
  const recorded = z.record(z.string(), z.json()).parse(wait.result)
  const { applicability, reasons } = assessCheckResult({ ...recorded, status: 'passed' }, current)
  if (applicability !== 'applies') {
    return close(reasons.at(-1) ?? 'result_mismatch')
  }
  if (wait.state === 'evidence') {
    const payload = {
      task: taskOf(wait),
      run: {
        provider: wait.binding.run.provider,
        repository: wait.binding.run.repository,
        id: wait.binding.run.runId,
        attempt: wait.binding.attempt
      },
      expected: checkExpectation(wait.binding, taskOf(wait)),
      result: recorded
    }
    const signal = { ...occurrenceOf(wait), signal: CHECK_SIGNAL, payload }
    if (depositJobSignal(db, identity, signal, now, digest(payload)) === 'closed') {
      return close('job_cancelled')
    }
  }
  db.prepare(
    `UPDATE check_waits SET state='delivered',reason=NULL,verified=?,settled=? WHERE ${KEY}`
  ).run(now, now, ...keyOf(wait))
  return { state: 'woken' }
}

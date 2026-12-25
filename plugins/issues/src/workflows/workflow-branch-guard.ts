import type { DatabaseSync } from 'node:sqlite'
import type { SqliteRow } from '../issue-store'
import type { IssueActor } from '../issue-types'
import type { IssueWriteScope } from '../issue-store'
import { parseActor, readNumberOrNull, readText, readTextOrNull } from '../issues-row-mapping'
import { workflowNameAt } from './workflow-definitions'
import {
  SYSTEM_ORIGIN,
  WORKFLOW_ACTOR,
  errorText,
  writeTx,
  type EngineContext,
  type TxEffects
} from './workflow-engine-context'
import { clearHold } from './workflow-holds'
import type {
  ReviewIdentity,
  ReviewProbe,
  ReviewProbeResult,
  WorkflowRuntimePorts
} from './workflow-launch-ports'
import { endRun } from './workflow-run-finish'
import { recheckFailure } from './workflow-run-recheck'
import { insertEvent, listHolds, readRun, type RunRow } from './workflow-run-rows'

export const GUARD_PROBE_INTERVAL_MS = 5 * 60_000
const FOLDER_KEY_PREFIX = 'folder:'
export const FILED_ON_BASE_REASON = 'filed on the base branch'
/** Stands in for a base the host can't name; hosts resolve it to origin's default branch. */
export const UNNAMED_BASE_REF = 'HEAD'
const UNKNOWN_REASON = "can't check the branch right now"

export type GuardStatus = 'unchecked' | 'open' | 'merged' | 'abandoned' | 'unknown'

export type GuardTarget = {
  repoId: string
  branch: string
  headCommit: string | null
  worktreeId: string
}

export type GuardRow = {
  runId: string
  repoId: string
  branch: string
  headCommit: string | null
  baseRef: string | null
  identity: ReviewIdentity | null
  status: GuardStatus
  statusReason: string | null
  checkedAt: number | null
}

export type BranchVerdict = {
  status: 'open' | 'merged' | 'abandoned' | 'unknown'
  reason: string | null
  identity: ReviewIdentity | null
  headCommit: string | null
}

/** Git reports a worktree's branch as a full ref; reviews and branch lookups take its short name. */
function shortBranchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/**
 * Where an issue was filed from, when its run must wait for that branch: an agent filed it
 * from a branch in a git project. A folder project never holds.
 */
export function guardTargetFor(filedBy: IssueActor, projectKey: string): GuardTarget | null {
  if (filedBy.kind === 'human' || projectKey.startsWith(FOLDER_KEY_PREFIX)) {
    return null
  }
  const { branch, worktreeId } = filedBy
  const separator = worktreeId ? worktreeId.indexOf('::') : -1
  if (!branch || !worktreeId || separator <= 0) {
    return null
  }
  return {
    repoId: worktreeId.slice(0, separator),
    branch: shortBranchName(branch),
    headCommit: filedBy.commit ?? null,
    worktreeId
  }
}

export function insertGuard(scope: IssueWriteScope, runId: string, target: GuardTarget): void {
  scope.db
    .prepare(
      `INSERT INTO workflow_branch_guards (run_id, repo_id, branch, head_commit, status)
       VALUES (?, ?, ?, ?, 'unchecked')`
    )
    .run(runId, target.repoId, target.branch, target.headCommit)
}

function guardFromRow(row: SqliteRow): GuardRow {
  const provider = readTextOrNull(row, 'review_provider')
  const number = readNumberOrNull(row, 'review_number')
  const repo = readTextOrNull(row, 'review_repo')
  const status = readText(row, 'status')
  return {
    runId: readText(row, 'run_id'),
    repoId: readText(row, 'repo_id'),
    branch: shortBranchName(readText(row, 'branch')),
    headCommit: readTextOrNull(row, 'head_commit'),
    baseRef: readTextOrNull(row, 'base_ref'),
    identity:
      (provider === 'github' || provider === 'gitlab') && repo !== null && number !== null
        ? { provider, repo, number }
        : null,
    status:
      status === 'open' || status === 'merged' || status === 'abandoned' || status === 'unknown'
        ? status
        : 'unchecked',
    statusReason: readTextOrNull(row, 'status_reason'),
    checkedAt: readNumberOrNull(row, 'checked_at')
  }
}

export function readGuard(db: DatabaseSync, runId: string): GuardRow | null {
  const row = db.prepare('SELECT * FROM workflow_branch_guards WHERE run_id = ?').get(runId)
  return row ? guardFromRow(row) : null
}

function baseBranchName(baseRef: string): string {
  return baseRef.replace(/^refs\/(heads|remotes\/origin)\//, '').replace(/^origin\//, '')
}

async function probe<T>(run: () => Promise<T>, fallback: (reason: string) => T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    return fallback(errorText(error))
  }
}

/**
 * Decides whether a branch has reached its base, following the guard's rule: merged by any
 * method, merged because its head is in the base, abandoned, can't tell, or still open. A review
 * is asked for by its stored identity, so a reused branch name never reads another review.
 */
export async function evaluateBranch(
  review: ReviewProbe,
  input: {
    repoId: string
    branch: string
    headCommit: string | null
    baseRef: string | null
    known: ReviewIdentity | null
  }
): Promise<BranchVerdict> {
  const verdict = (
    status: BranchVerdict['status'],
    reason: string | null,
    identity: ReviewIdentity | null,
    headCommit: string | null
  ): BranchVerdict => ({ status, reason, identity, headCommit })
  if (input.baseRef && input.branch === baseBranchName(input.baseRef)) {
    return verdict('merged', FILED_ON_BASE_REASON, input.known, input.headCommit)
  }
  const found: ReviewProbeResult = await probe(
    () =>
      review.byBranch({
        repoId: input.repoId,
        branch: input.branch,
        headCommit: input.headCommit,
        known: input.known
      }),
    (reason) => ({ state: 'unknown', reason })
  )
  if (found.state === 'merged') {
    return verdict('merged', 'review merged', found.identity, input.headCommit)
  }
  if (found.state === 'closed') {
    return verdict('abandoned', 'PR closed without merging', found.identity, input.headCommit)
  }
  const open = found.state === 'open' || found.state === 'draft'
  const identity = found.state === 'open' || found.state === 'draft' ? found.identity : input.known
  const headResult = await probe(
    () => review.branchHead({ repoId: input.repoId, branch: input.branch }),
    () => 'unknown' as const
  )
  const missing = headResult === 'missing'
  const head = typeof headResult === 'object' ? headResult.head : missing ? null : input.headCommit
  const commit = head ?? input.headCommit
  const { baseRef } = input
  const contained =
    commit !== null && baseRef !== null
      ? await probe(
          () => review.containedInBase({ repoId: input.repoId, commit, baseRef }),
          () => 'unknown' as const
        )
      : 'unknown'
  if (contained === 'yes') {
    return verdict('merged', 'branch is in the base', identity, commit)
  }
  if (open) {
    return verdict('open', null, identity, commit)
  }
  if (missing) {
    return contained === 'no'
      ? verdict('abandoned', 'branch deleted', identity, commit)
      : verdict('unknown', UNKNOWN_REASON, identity, commit)
  }
  if (found.state === 'unknown' || headResult === 'unknown' || contained === 'unknown') {
    return verdict('unknown', UNKNOWN_REASON, identity, commit)
  }
  return verdict('open', null, identity, commit)
}

/** The base a guarded branch must reach: the plan's, else the default branch the host names. */
export async function guardBaseRef(
  ports: Pick<WorkflowRuntimePorts, 'planning' | 'review'>,
  input: { repoId: string; worktreeId: string | null }
): Promise<string | null> {
  const planned = await probe(
    () => ports.planning.baseRefFor(input),
    () => null
  )
  return (
    planned ??
    (await probe(
      () => ports.review.defaultBase({ repoId: input.repoId }),
      () => null
    ))
  )
}

function heldGuardRows(db: DatabaseSync): GuardRow[] {
  return db
    .prepare(
      `SELECT g.* FROM workflow_branch_guards g
       JOIN workflow_run_holds h ON h.run_id = g.run_id AND h.reason = 'branch'
       JOIN workflow_runs r ON r.id = g.run_id
       WHERE project_permitted(r.project_key) AND r.state = 'held' ORDER BY r.created_at, r.rowid`
    )
    .all()
    .map(guardFromRow)
}

function filedByWorktree(db: DatabaseSync, issueUid: string): string | null {
  const row = db.prepare('SELECT filed_by_json FROM issues WHERE uid = ?').get(issueUid)
  const actor = row ? parseActor(readText(row, 'filed_by_json')) : null
  return actor && actor.kind !== 'human' ? (actor.worktreeId ?? null) : null
}

/** Re-checks a run that was held on its branch once nothing else holds it. */
function resumeAfterBranch(scope: IssueWriteScope, fx: TxEffects, run: RunRow): void {
  if (listHolds(scope.db, run.id).length > 0) {
    return
  }
  const reason = recheckFailure(scope, run, 'held')
  if (reason) {
    endRun(scope, fx, run.id, 'dropped', reason)
  }
}

function applyVerdict(
  ctx: EngineContext,
  guard: GuardRow,
  verdict: BranchVerdict,
  baseRef: string | null
): void {
  writeTx(ctx, SYSTEM_ORIGIN, (scope, fx) => {
    scope.db
      .prepare(
        `UPDATE workflow_branch_guards SET status = ?, status_reason = ?, checked_at = ?,
           head_commit = COALESCE(?, head_commit), base_ref = COALESCE(?, base_ref),
           review_provider = COALESCE(?, review_provider), review_repo = COALESCE(?, review_repo),
           review_number = COALESCE(?, review_number)
         WHERE run_id = ?`
      )
      .run(
        verdict.status,
        verdict.reason,
        scope.now,
        verdict.headCommit,
        baseRef,
        verdict.identity?.provider ?? null,
        verdict.identity?.repo ?? null,
        verdict.identity?.number ?? null,
        guard.runId
      )
    const run = readRun(scope.db, guard.runId)
    if (!run || run.state !== 'held') {
      return
    }
    if (verdict.status === 'merged') {
      const released = clearHold(
        scope,
        run,
        'branch',
        WORKFLOW_ACTOR,
        `Branch ${guard.branch} merged, so the workflow was released`
      )
      if (released) {
        resumeAfterBranch(scope, fx, run)
      }
      return
    }
    if (verdict.status === 'abandoned' && guard.status !== 'abandoned') {
      const name = workflowNameAt(scope.db, run.workflowUid, run.workflowRev)
      insertEvent(scope, {
        projectKey: run.projectKey,
        issueUid: run.issueUid,
        runId: run.id,
        workflowUid: run.workflowUid,
        stepId: null,
        kind: 'held',
        actor: WORKFLOW_ACTOR,
        summary: `Branch ${guard.branch} was abandoned: ${verdict.reason ?? 'closed'}`,
        data: { reason: 'branch', abandoned: true }
      })
      fx.attention((port) =>
        port.notify({
          title: `${name} is waiting on an abandoned branch`,
          body: `${guard.branch} was closed without merging. Run against main or dismiss.`,
          to: ['desktop', 'mobile'],
          attentionKey: `branch-abandoned:${run.id}`
        })
      )
    }
  })
}

/**
 * Probes the branch of every run held on one, at most once per interval each. `force` skips the
 * interval and `only` narrows the probe to one repo and branch, which is how a polled pull
 * request accelerates a release. Nothing here launches work.
 */
export async function probeGuards(
  ctx: EngineContext,
  options: { force?: boolean; only?: { repoId: string; branch: string } } = {}
): Promise<void> {
  const ports = ctx.ports()
  if (!ports) {
    return
  }
  const db = ctx.store.connection()
  for (const guard of heldGuardRows(db)) {
    const { only } = options
    if (only && (only.repoId !== guard.repoId || only.branch !== guard.branch)) {
      continue
    }
    const due = guard.checkedAt === null || ctx.now() - guard.checkedAt >= GUARD_PROBE_INTERVAL_MS
    if (!options.force && !due) {
      continue
    }
    const run = readRun(db, guard.runId)
    if (!run) {
      continue
    }
    const baseRef =
      guard.baseRef ??
      (await guardBaseRef(ports, {
        repoId: guard.repoId,
        worktreeId: filedByWorktree(db, run.issueUid)
      }))
    const verdict = await evaluateBranch(ports.review, {
      repoId: guard.repoId,
      branch: guard.branch,
      headCommit: guard.headCommit,
      baseRef: baseRef ?? UNNAMED_BASE_REF,
      known: guard.identity
    })
    try {
      applyVerdict(ctx, guard, verdict, baseRef)
    } catch (error) {
      ctx.log('branch guard update failed', error)
    }
  }
}

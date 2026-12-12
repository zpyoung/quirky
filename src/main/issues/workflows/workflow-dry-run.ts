import type Database from '../../sqlite/sync-database'
import { IssuesError } from '../../../shared/issues/issues-error'
import type { IssueRecord } from '../../../shared/issues/issue-types'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type IssueMatchFacts,
  type PinnedPlan,
  type WorkflowDryRun
} from '../../../shared/issues/workflows/workflow-run-types'
import {
  matchesCriteria,
  matchesTrigger
} from '../../../shared/issues/workflows/workflow-trigger-match'
import {
  WORKFLOW_END_STEP,
  type StartWorkStep,
  type StepRef,
  type WorkflowDefinition,
  type WorkflowStep
} from '../../../shared/issues/workflows/workflow-types'
import {
  validateWorkflow,
  type WorkflowValidationContext
} from '../../../shared/issues/workflows/workflow-validation'
import {
  locateWorkflowProblems,
  parseWorkflowYaml
} from '../../../shared/issues/workflows/workflow-yaml'
import { readIssueMatchFacts } from '../issue-store'
import { readProject } from '../issues-projects'
import { loadIssue, readNumber, readText } from '../issues-row-mapping'
import { evaluateBranch, guardTargetFor } from './workflow-branch-guard'
import { liveWorkflows, readWorkflow, workflowNameAt } from './workflow-definitions'
import {
  MAX_CHAIN_DEPTH,
  errorText,
  hostMaxActive,
  isPaused,
  type EngineContext
} from './workflow-engine-context'
import { isPlanFailure, resolvePlan, snapshotRevFor, type PlanFailure } from './workflow-plan'
import {
  describeIssueAction,
  describeWait,
  explainCondition,
  ordinal
} from './workflow-dry-run-text'
import { reservationOf } from './workflow-reservations'
import { SLOT_STEP_KINDS, SLOT_STEP_STATES } from './workflow-run-rows'

export type DryRunInput = {
  projectKey: string
  slug: string
  /** What is under test: the saved live definition, or an unsaved draft. */
  definition: WorkflowDefinition
  /** Null for a workflow that has not been saved yet. */
  workflowUid: string | null
  issueUid: string
  /** Step id to the output that step is assumed to end with. */
  assume?: Record<string, string>
}

type Candidate = {
  uid: string | null
  slug: string
  name: string
  position: number
  definition: WorkflowDefinition
  pausedReason: 'failures' | null
  tested: boolean
}

type StartWorkPlan = { step: StartWorkStep; plan: PinnedPlan | PlanFailure | null }

type PathWalk = {
  path: WorkflowDryRun['path']
  firstWork: StartWorkPlan | null
  approval: WorkflowDryRun['approval']
  planFailed: boolean
}

const FOLDER_KEY_PREFIX = 'folder:'
const BASE_PREFIX = /^refs\/(heads|remotes\/origin)\/|^origin\//

/**
 * Reads a draft's YAML the way a save would: the same parse and the same validation, and the
 * same `invalid_argument` with located problems when it does not pass. Nothing is written.
 */
export function parseDraftDefinition(
  slug: string,
  yaml: string,
  context: WorkflowValidationContext
): WorkflowDefinition {
  const parsed = parseWorkflowYaml(slug, yaml)
  const problems = [...parsed.problems]
  if (parsed.definition) {
    problems.push(...validateWorkflow(parsed.definition, context))
  }
  if (!parsed.definition || problems.length > 0) {
    throw new IssuesError('invalid_argument', 'The workflow has problems', {
      problems: locateWorkflowProblems(yaml, problems)
    })
  }
  return parsed.definition
}

function approvalMode(definition: WorkflowDefinition, step: StartWorkStep): 'ask' | 'auto' {
  return step.action === 'feed_workstream' ? 'ask' : (step.approval ?? definition.approval)
}

function nextRef(step: WorkflowStep, output: string): StepRef | undefined {
  switch (step.type) {
    case 'condition':
      return output === 'yes' ? step.yes : step.no
    case 'action':
      return output === 'failed' ? step.failed : step.done
    case 'wait':
      return output === 'not_met' ? step.notMet : step.met
    case 'issue_action':
      return output === 'failed' ? step.failed : step.next
    case 'notify':
      return step.next
  }
}

function slotCount(
  db: Database.Database,
  filter: { workflowUid?: string | null; workspaceKey?: string | null }
): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE s.state IN (SELECT value FROM json_each(?)) AND s.kind IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR r.workflow_uid = ?)
         AND (? IS NULL OR (s.kind = 'worktree_run' AND json_extract(s.plan_json, '$.workspaceKey') = ?))`
    )
    .get(
      JSON.stringify(SLOT_STEP_STATES),
      JSON.stringify(SLOT_STEP_KINDS),
      filter.workflowUid ?? null,
      filter.workflowUid ?? null,
      filter.workspaceKey ?? null,
      filter.workspaceKey ?? null
    )
  return row ? readNumber(row, 'total') : 0
}

function queuedAhead(db: Database.Database, workflowUid: string | null): number {
  if (workflowUid === null) {
    return 0
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS queued FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
       WHERE s.state = 'queued' AND r.workflow_uid = ? AND r.state IN ('queued', 'held')`
    )
    .get(workflowUid)
  return row ? readNumber(row, 'queued') : 0
}

function claimedByOthers(
  db: Database.Database,
  facts: IssueMatchFacts,
  now: number
): string | null {
  const inFlight = db
    .prepare(
      `SELECT workflow_uid, workflow_rev FROM workflow_runs
       WHERE issue_uid = ? AND claiming = 1 AND state IN (SELECT value FROM json_each(?))`
    )
    .get(facts.uid, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES))
  if (inFlight) {
    const name = workflowNameAt(
      db,
      readText(inFlight, 'workflow_uid'),
      readNumber(inFlight, 'workflow_rev')
    )
    return `already being worked by ${name}`
  }
  const working = facts.status === 'in_progress' && facts.workedByKind !== null
  return reservationOf(db, facts.uid, now) || working
    ? 'already being worked by your session'
    : null
}

function hasAutomaticRun(db: Database.Database, workflowUid: string, issueUid: string): boolean {
  return (
    db
      .prepare(
        "SELECT 1 AS present FROM workflow_runs WHERE workflow_uid = ? AND issue_uid = ? AND origin = 'automatic'"
      )
      .get(workflowUid, issueUid) !== undefined
  )
}

function candidatesFor(db: Database.Database, input: DryRunInput): Candidate[] {
  const others: Candidate[] = liveWorkflows(db, input.projectKey)
    .filter((workflow) => workflow.uid !== input.workflowUid)
    .map((workflow) => ({
      uid: workflow.uid,
      slug: workflow.slug,
      name: workflow.definition.name,
      position: workflow.position,
      definition: workflow.definition,
      pausedReason: workflow.pausedReason,
      tested: false
    }))
  const saved = input.workflowUid ? readWorkflow(db, input.workflowUid) : null
  const last = Math.max(0, ...others.map((candidate) => candidate.position))
  const tested: Candidate = {
    uid: input.workflowUid,
    slug: input.slug,
    name: input.definition.name,
    position: saved?.position ?? last + 1,
    definition: input.definition,
    pausedReason: saved?.pausedReason ?? null,
    tested: true
  }
  return [...others, tested].sort((a, b) => a.position - b.position)
}

type Verdict = Pick<WorkflowDryRun, 'winner' | 'alsoRuns' | 'skip'>

function decideWinner(
  db: Database.Database,
  candidates: Candidate[],
  facts: IssueMatchFacts,
  now: number
): Verdict {
  const matching = candidates.filter(
    (candidate) =>
      matchesTrigger(candidate.definition.trigger, facts, now) &&
      (candidate.definition.trigger.acceptAutomationFiled || facts.automationDepth === 0)
  )
  const tested = candidates.find((candidate) => candidate.tested)
  const verdict: Verdict = { winner: null, alsoRuns: [], skip: null }
  if (tested && !matching.includes(tested)) {
    const automation = !tested.definition.trigger.acceptAutomationFiled && facts.automationDepth > 0
    verdict.skip = automation
      ? "Filed by automation, so workflows don't apply"
      : "This issue doesn't match the trigger now, so only a manual run would start it"
  }
  const external = claimedByOthers(db, facts, now)
  let claimedBy: string | null = null
  matching.forEach((candidate, index) => {
    if (candidate.uid && hasAutomaticRun(db, candidate.uid, facts.uid)) {
      verdict.skip =
        candidate === tested ? 'Skipped: a run already started on this issue' : verdict.skip
      return
    }
    if (!candidate.definition.claimsIssue) {
      verdict.alsoRuns.push(candidate.name)
      return
    }
    const blocked = claimedBy ? `claimed by ${claimedBy}` : external
    if (blocked) {
      verdict.skip = candidate === tested ? `Skipped: ${blocked}` : verdict.skip
      return
    }
    claimedBy = candidate.name
    verdict.winner = { slug: candidate.slug, position: index + 1, matching: matching.length }
  })
  return verdict
}

async function guardAndHolds(
  ctx: EngineContext,
  issue: IssueRecord,
  facts: IssueMatchFacts,
  pausedReason: 'failures' | null
): Promise<{ guard: string; hold: string | null }> {
  const db = ctx.store.connection()
  const holds: string[] = []
  const target = guardTargetFor(issue.filedBy, issue.projectKey)
  let guard = issue.projectKey.startsWith(FOLDER_KEY_PREFIX)
    ? 'Not held: a folder project has no branch to wait for'
    : 'Not held: it was not filed from a branch'
  if (target) {
    const ports = ctx.ports()
    if (!ports) {
      guard = `Filed on branch ${target.branch}, but whether it has merged is unknown here`
    } else {
      const baseRef = await ports.planning
        .baseRefFor({ repoId: target.repoId, worktreeId: target.worktreeId })
        .catch(() => null)
      const verdict = await evaluateBranch(ports.review, {
        repoId: target.repoId,
        branch: target.branch,
        headCommit: target.headCommit,
        baseRef: baseRef ?? null,
        known: null
      })
      if (verdict.status === 'merged') {
        guard =
          baseRef && target.branch === baseRef.replace(BASE_PREFIX, '')
            ? `Filed on ${target.branch}, so there is nothing to wait for`
            : `Filed on branch ${target.branch}, which has merged, so there is nothing to wait for`
      } else {
        guard = `Filed on branch ${target.branch}`
        holds.push(`Waiting for branch ${target.branch} to merge`)
      }
    }
  }
  if (facts.automationDepth > MAX_CHAIN_DEPTH) {
    holds.push(`Chain depth ${facts.automationDepth} is over the limit of ${MAX_CHAIN_DEPTH}`)
  }
  if (isPaused(db)) {
    holds.push('Issue automation is paused')
  }
  if (pausedReason !== null) {
    holds.push('Paused after 3 failures')
  }
  return { guard, hold: holds.length > 0 ? holds.join('; ') : null }
}

function capText(
  db: Database.Database,
  input: DryRunInput,
  first: StartWorkPlan | null,
  planFailed: boolean
): string {
  if (!first) {
    return planFailed
      ? "The plan can't be made, so no slot would be used"
      : 'No work starts on this path, so it uses no slot'
  }
  const { plan } = first
  if (!plan || isPlanFailure(plan)) {
    return "The plan can't be made, so no slot would be used"
  }
  if (plan.action === 'feed_workstream') {
    return 'Feeding a workstream uses no slot'
  }
  const { maxActive } = input.definition
  const workflowActive = slotCount(db, { workflowUid: input.workflowUid ?? '' })
  const hostActive = slotCount(db, {})
  const hostMax = hostMaxActive(db)
  const line = (): string => ordinal(queuedAhead(db, input.workflowUid) + 1)
  if (workflowActive >= maxActive) {
    return `${workflowActive} of ${maxActive} active, so it would queue ${line()} in line`
  }
  if (hostActive >= hostMax) {
    return `${hostActive} of ${hostMax} active on this host, so it would queue ${line()} in line`
  }
  if (plan.workspaceKey && slotCount(db, { workspaceKey: plan.workspaceKey }) >= 1) {
    return `Another run is active in this folder, so it would queue ${line()} in line`
  }
  return `${workflowActive} of ${maxActive} active, so it would start at once`
}

/**
 * What a run of the workflow would do for one issue, with nothing started and nothing written:
 * the same trigger matcher, claim check, plan resolution and cap count the engine uses, and a
 * path through the steps in which each step ends with the output the caller assumed (`done` and
 * `met` by default). Conditions read the issue as it is now.
 */
export async function dryRunWorkflow(
  ctx: EngineContext,
  input: DryRunInput
): Promise<WorkflowDryRun> {
  const db = ctx.store.connection()
  const issue = loadIssue(db, input.issueUid)
  const facts = readIssueMatchFacts(db, input.issueUid)
  if (!issue || !facts) {
    throw new IssuesError('not_found', 'Issue not found')
  }
  const candidates = candidatesFor(db, input)
  const tested = candidates.find((candidate) => candidate.tested)
  const verdict = decideWinner(db, candidates, facts, ctx.now())
  const { guard, hold } = await guardAndHolds(ctx, issue, facts, tested?.pausedReason ?? null)
  const { path, firstWork, approval, planFailed } = await walkPath(ctx, input, issue, facts)
  return {
    ...verdict,
    guard,
    path,
    approval,
    cap: capText(db, input, firstWork, planFailed),
    hold
  }
}

async function planFor(
  ctx: EngineContext,
  step: StartWorkStep,
  issue: IssueRecord
): Promise<PinnedPlan | PlanFailure | null> {
  const ports = ctx.ports()
  if (!ports) {
    return null
  }
  const db = ctx.store.connection()
  const stored = readProject(db, issue.projectKey)
  try {
    const { plan } = await resolvePlan(step, issue, {
      planning: ports.planning,
      pipelines: ports.pipelines,
      project: {
        key: issue.projectKey,
        isFolder: issue.projectKey.startsWith(FOLDER_KEY_PREFIX),
        sourceRepoIds: stored?.sourceRepoIds ?? []
      },
      snapshotRev: (entry) => snapshotRevFor(db, entry)
    })
    return plan
  } catch (error) {
    return { failed: true, code: 'repo_unavailable', reason: errorText(error) }
  }
}

async function walkPath(
  ctx: EngineContext,
  input: DryRunInput,
  issue: IssueRecord,
  facts: IssueMatchFacts
): Promise<PathWalk> {
  const { definition, assume = {} } = input
  const path: WorkflowDryRun['path'] = []
  let firstWork: StartWorkPlan | null = null
  let approval: WorkflowDryRun['approval'] = null
  let approvalSettled = false
  let planFailed = false
  const seen = new Set<string>()
  let ref: StepRef | undefined = definition.start
  while (ref !== undefined && ref !== WORKFLOW_END_STEP && !seen.has(ref)) {
    seen.add(ref)
    const stepId: string = ref
    const step: WorkflowStep | undefined = definition.steps[stepId]
    if (!step) {
      break
    }
    let output = assume[stepId]
    let explanation: string
    switch (step.type) {
      case 'condition': {
        const matched = output ? output === 'yes' : matchesCriteria(step.when, facts)
        output = matched ? 'yes' : 'no'
        explanation = explainCondition(step.when, facts, matched)
        break
      }
      case 'action': {
        const plan = await planFor(ctx, step, issue)
        if (plan && isPlanFailure(plan)) {
          planFailed = true
          output = 'failed'
          explanation = `Can't start: ${plan.reason}`
        } else {
          firstWork ??= { step, plan }
          if (!approvalSettled) {
            approvalSettled = true
            approval = plan ? { mode: approvalMode(definition, step), summary: plan.summary } : null
          }
          output = output === 'failed' ? 'failed' : 'done'
          explanation = `${plan?.summary ?? step.action}, assumed ${output === 'failed' ? 'to fail' : 'done'}`
        }
        break
      }
      case 'wait':
        if (step.for === 'approval' && !approvalSettled) {
          approvalSettled = true
          approval = { mode: 'ask', summary: `Waits for ${describeWait(step)}` }
        }
        output = output === 'not_met' ? 'not_met' : 'met'
        explanation = `Waits for ${describeWait(step)}, assumed ${output === 'met' ? 'met' : 'not met'}`
        break
      case 'issue_action':
        output = output === 'failed' ? 'failed' : 'next'
        explanation = `${describeIssueAction(step)}${output === 'failed' ? ', assumed to fail' : ''}`
        break
      case 'notify':
        output = 'next'
        explanation = `Notifies ${step.to.join(' and ')}`
        break
    }
    ref = nextRef(step, output)
    if (ref === undefined) {
      explanation += output === 'failed' ? ', which ends the run failed' : ', which ends the run'
    }
    path.push({ stepId, output, explanation })
  }
  return { path, firstWork, approval, planFailed }
}

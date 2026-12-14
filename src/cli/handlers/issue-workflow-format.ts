import type { IssueActor } from '../../shared/issues/issue-types'
import type {
  ContinuingWork,
  SaveWorkflowResult,
  WorkflowDetail,
  WorkflowDryRun,
  WorkflowHostSettings,
  WorkflowRunSummary,
  WorkflowSummary
} from '../../shared/issues/workflows/workflow-run-types'
import type { WorkflowProblem } from '../../shared/issues/workflows/workflow-types'

const NO_WORKFLOWS = 'No workflows'

/** `<line>:<column> <message>`, or the bare message for a problem with no position. */
export function formatProblem(problem: WorkflowProblem): string {
  return problem.line === undefined
    ? problem.message
    : `${problem.line}:${problem.column ?? 1} ${problem.message}`
}

/** The problems an `invalid_argument` failure carries, or none when it carries other data. */
export function problemsOfError(data: unknown): WorkflowProblem[] {
  if (typeof data !== 'object' || data === null || !('problems' in data)) {
    return []
  }
  const { problems } = data
  return Array.isArray(problems)
    ? problems.filter(
        (problem): problem is WorkflowProblem =>
          typeof problem === 'object' &&
          problem !== null &&
          'message' in problem &&
          typeof problem.message === 'string'
      )
    : []
}

function actorLabel(actor: IssueActor): string {
  switch (actor.kind) {
    case 'human':
      return 'you'
    case 'agent':
      return actor.tool
    case 'unknown-agent':
      return 'an agent'
  }
}

function workflowState(workflow: WorkflowSummary): 'on' | 'off' | 'paused' {
  if (!workflow.enabled) {
    return 'off'
  }
  return workflow.pausedReason === null ? 'on' : 'paused'
}

/** `<position>  <slug>  <on|off|paused>  <approval>  <active>/<max>  <name>`, with a review note when a proposal waits. */
export function formatWorkflowLine(workflow: WorkflowSummary): string {
  const review =
    workflow.proposedRev === null ? '' : `  (rev ${workflow.proposedRev} waiting for review)`
  return `${workflow.position}  ${workflow.slug}  ${workflowState(workflow)}  ${workflow.approval}  ${workflow.active}/${workflow.maxActive}  ${workflow.name}${review}`
}

export function formatWorkflowList(result: {
  workflows: WorkflowSummary[]
  settings?: WorkflowHostSettings
}): string {
  const lines = result.workflows.map(formatWorkflowLine)
  if (result.settings?.paused) {
    lines.push('Automation is paused on this host.')
  }
  return lines.length > 0 ? lines.join('\n') : NO_WORKFLOWS
}

export function formatWorkflowDetail(detail: WorkflowDetail, options: { yaml: boolean }): string {
  if (options.yaml) {
    return detail.yaml.replace(/\n$/, '')
  }
  const lines = [
    formatWorkflowLine(detail),
    `  Trigger: ${detail.triggerSummary}`,
    `  ${detail.claimsIssue ? 'Claims the issue' : 'Also runs, never starts work'}; ${detail.matchesToday} match now`,
    `  Live rev ${detail.liveRev ?? 'none'}, file ${detail.fileState}`
  ]
  if (detail.proposed) {
    lines.push(
      `  Rev ${detail.proposed.rev} proposed by ${actorLabel(detail.proposed.author)}${detail.proposed.proposesEnable ? ' to turn it on' : ''}; it waits for review in Quirky`
    )
  }
  lines.push(...detail.problems.map((problem) => `  ${formatProblem(problem)}`))
  return lines.join('\n')
}

export function formatSavedWorkflow(result: SaveWorkflowResult): string {
  return formatWorkflowLine(result.workflow)
}

/** What a person must hear when the host saved a proposal instead of changing the live workflow. */
export function proposalNotice(result: SaveWorkflowResult): string | null {
  return result.status === 'proposed'
    ? `Saved as rev ${result.proposedRev}. It waits for review in Quirky and does not run yet.`
    : null
}

/** `<run-id>  <issue-id>  <workflow>  <state>  <reason or step>`, then one line per hold. */
export function formatRunLine(run: WorkflowRunSummary): string {
  const state = run.needsAttention ? 'needs attention' : run.state
  const detail = run.needsAttention ?? run.stateReason ?? run.cursorStepId ?? ''
  const holds = run.holds.map(
    (hold) => `\n  held: ${hold.reason}${hold.detail ? ` (${hold.detail})` : ''}`
  )
  return (
    `${run.id}  ${run.issueId}  ${run.workflowName}  ${state}  ${detail}`.trimEnd() + holds.join('')
  )
}

export function formatRuns(result: { runs: WorkflowRunSummary[] }): string {
  return result.runs.length > 0 ? result.runs.map(formatRunLine).join('\n') : 'No runs'
}

export function formatRun(result: { run: WorkflowRunSummary }): string {
  return formatRunLine(result.run)
}

function continuingLine(work: ContinuingWork): string {
  return `  ${work.label} (${work.stop.kind} ${work.stop.id})`
}

export function formatCancelledRun(result: {
  run: WorkflowRunSummary
  continuing: ContinuingWork[]
}): string {
  const lines = [formatRunLine(result.run)]
  if (result.continuing.length > 0) {
    lines.push('Still running:', ...result.continuing.map(continuingLine))
  }
  return lines.join('\n')
}

/** The Test panel rows, one per line. */
export function formatDryRun(dryRun: WorkflowDryRun): string {
  const lines = [
    dryRun.winner
      ? `Winner: ${dryRun.winner.slug} (position ${dryRun.winner.position}, ${dryRun.winner.matching} match)`
      : 'Winner: none'
  ]
  if (dryRun.alsoRuns.length > 0) {
    lines.push(`Also runs: ${dryRun.alsoRuns.join(', ')}`)
  }
  if (dryRun.skip) {
    lines.push(`Skipped: ${dryRun.skip}`)
  }
  lines.push(`Guard: ${dryRun.guard}`)
  for (const row of dryRun.path) {
    lines.push(`Path: ${row.stepId}  ${row.output}  ${row.explanation}`)
  }
  if (dryRun.approval) {
    lines.push(`Approval: ${dryRun.approval.mode}  ${dryRun.approval.summary}`)
  }
  lines.push(`Cap: ${dryRun.cap}`)
  if (dryRun.hold) {
    lines.push(`Hold: ${dryRun.hold}`)
  }
  return lines.join('\n')
}

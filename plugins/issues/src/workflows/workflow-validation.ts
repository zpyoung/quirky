import {
  NEW_WORKSTREAM_PIPELINE_REASON,
  oneOffPipelineBlock,
  oneOffPipelineBlockReason
} from './pipeline-selection'
import type { PipelineLibraryEntry } from './pipeline-selection'
import {
  WORKFLOW_END_STEP,
  WORKFLOW_TEMPLATE_TOKEN_PATTERN,
  workflowStepOutputs,
  type StartWorkStep,
  type WorkflowDefinition,
  type WorkflowProblem,
  type WorkflowStep
} from './workflow-types'

/** What validation needs to know about the host; passed in so the check stays pure. */
export type WorkflowValidationContext = {
  isFolderProject: boolean
  pipelines: readonly PipelineLibraryEntry[]
  /** The project's source repos. Empty for a folder project. */
  repoIds: readonly string[]
  workstreams: readonly { id: string }[]
  bots: readonly { id: string }[]
  /** False on a host where bots do not run. */
  botsAvailable: boolean
}

const ALSO_RUNS_MESSAGE =
  "Also runs workflows can't start work, because another workflow may already have claimed the issue"
const TEMPLATE_PLACEHOLDER = /\{\{[^{}]*\}\}/g
const ANCHORED_TEMPLATE_TOKEN = new RegExp(`^${WORKFLOW_TEMPLATE_TOKEN_PATTERN.source}$`)

type Edge = { stepId: string; field: string; target: string }

function outputEdges(steps: Record<string, WorkflowStep>): Edge[] {
  return Object.entries(steps).flatMap(([stepId, step]) =>
    workflowStepOutputs(step).map(({ field, target }) => ({ stepId, field, target }))
  )
}

function reachableFrom(starts: readonly string[], successors: Map<string, string[]>): Set<string> {
  const seen = new Set<string>()
  const pending = [...starts]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (seen.has(next)) {
      continue
    }
    seen.add(next)
    pending.push(...(successors.get(next) ?? []))
  }
  return seen
}

function graphProblems(definition: WorkflowDefinition): WorkflowProblem[] {
  const { steps } = definition
  const problems: WorkflowProblem[] = []
  const edges = outputEdges(steps)
  const known = (ref: string): boolean => ref === WORKFLOW_END_STEP || Object.hasOwn(steps, ref)

  if (!known(definition.start)) {
    problems.push({
      code: 'unknown_step',
      message: `No step named "${definition.start}"`,
      field: 'start'
    })
  }
  for (const edge of edges) {
    if (!known(edge.target)) {
      problems.push({
        code: 'unknown_step',
        message: `No step named "${edge.target}"`,
        stepId: edge.stepId,
        field: edge.field
      })
    }
  }

  const successors = new Map<string, string[]>()
  const predecessors = new Map<string, string[]>()
  for (const edge of edges) {
    const target = known(edge.target) ? edge.target : WORKFLOW_END_STEP
    successors.set(edge.stepId, [...(successors.get(edge.stepId) ?? []), target])
    predecessors.set(target, [...(predecessors.get(target) ?? []), edge.stepId])
  }

  for (const stepId of Object.keys(steps)) {
    if (reachableFrom(successors.get(stepId) ?? [], successors).has(stepId)) {
      problems.push({
        code: 'cycle',
        message: `Step "${stepId}" can lead back to itself`,
        stepId
      })
    }
  }

  const reachesEnd = reachableFrom([WORKFLOW_END_STEP], predecessors)
  for (const edge of edges) {
    const isStep = Object.hasOwn(steps, edge.target)
    if (isStep && !reachesEnd.has(edge.target)) {
      problems.push({
        code: 'no_path_to_end',
        message: `"${edge.target}" never reaches the end of the workflow`,
        stepId: edge.stepId,
        field: edge.field
      })
    }
  }
  if (Object.hasOwn(steps, definition.start) && !reachesEnd.has(definition.start)) {
    problems.push({
      code: 'no_path_to_end',
      message: `"${definition.start}" never reaches the end of the workflow`,
      field: 'start'
    })
  }

  const reachable = reachableFrom([definition.start], successors)
  for (const stepId of Object.keys(steps)) {
    if (known(definition.start) && !reachable.has(stepId)) {
      problems.push({
        code: 'unreachable_step',
        message: `Step "${stepId}" is never reached from the start`,
        stepId
      })
    }
  }
  return problems
}

function pipelineProblems(
  stepId: string,
  step: Extract<StartWorkStep, { action: 'worktree_run' | 'new_workstream' }>,
  context: WorkflowValidationContext
): WorkflowProblem[] {
  if (step.pipeline === undefined) {
    return []
  }
  if (step.action === 'new_workstream') {
    return [
      {
        code: 'pipeline_invalid',
        message: NEW_WORKSTREAM_PIPELINE_REASON,
        stepId,
        field: 'pipeline'
      }
    ]
  }
  const entry = context.pipelines.find((candidate) => candidate.id === step.pipeline)
  if (!entry) {
    return [
      {
        code: 'pipeline_not_found',
        message: `No pipeline named "${step.pipeline}"`,
        stepId,
        field: 'pipeline'
      }
    ]
  }
  const block = oneOffPipelineBlock(entry, context.isFolderProject)
  if (block === null) {
    return []
  }
  const reason = oneOffPipelineBlockReason(block, entry.definition)
  return [
    block === 'invalid'
      ? { code: 'pipeline_invalid', message: reason, stepId, field: 'pipeline' }
      : {
          code: 'pipeline_needs_git',
          message: `This pipeline ${reason}, and this project is a folder`,
          stepId,
          field: 'pipeline'
        }
  ]
}

function repoProblems(
  stepId: string,
  step: Extract<StartWorkStep, { action: 'worktree_run' | 'new_workstream' }>,
  context: WorkflowValidationContext
): WorkflowProblem[] {
  const problems: WorkflowProblem[] = []
  if (context.isFolderProject && step.action === 'worktree_run') {
    for (const field of ['repo', 'base'] as const) {
      if (step[field] !== undefined) {
        problems.push({
          code: 'schema',
          message: 'A folder project has no repo or base',
          stepId,
          field
        })
      }
    }
    return problems
  }
  if (step.repo === undefined) {
    const needsName = context.isFolderProject || context.repoIds.length !== 1
    if (needsName) {
      problems.push({
        code: 'repo_required',
        message: context.isFolderProject
          ? 'A new workstream creates worktrees, so name the repo it should use'
          : `This project has ${context.repoIds.length} repos, so name the one to use`,
        stepId,
        field: 'repo'
      })
    }
  } else if (!context.isFolderProject && !context.repoIds.includes(step.repo)) {
    problems.push({
      code: 'repo_not_found',
      message: `This project has no repo "${step.repo}"`,
      stepId,
      field: 'repo'
    })
  }
  return problems
}

function actionProblems(
  stepId: string,
  step: StartWorkStep,
  context: WorkflowValidationContext
): WorkflowProblem[] {
  switch (step.action) {
    case 'worktree_run':
    case 'new_workstream':
      return [...repoProblems(stepId, step, context), ...pipelineProblems(stepId, step, context)]
    case 'feed_workstream':
      return context.workstreams.some((workstream) => workstream.id === step.workstream)
        ? []
        : [
            {
              code: 'workstream_not_found',
              message: `No workstream "${step.workstream}"`,
              stepId,
              field: 'workstream'
            }
          ]
    case 'hand_to_bot':
      if (!context.botsAvailable) {
        return [
          {
            code: 'bots_unavailable',
            message: "Bots don't run on this host",
            stepId,
            field: 'bot'
          }
        ]
      }
      return context.bots.some((bot) => bot.id === step.bot)
        ? []
        : [{ code: 'bot_not_found', message: `No bot "${step.bot}"`, stepId, field: 'bot' }]
  }
}

function templateProblems(
  stepId: string,
  field: string,
  text: string | undefined
): WorkflowProblem[] {
  if (text === undefined) {
    return []
  }
  return [...text.matchAll(TEMPLATE_PLACEHOLDER)]
    .filter((match) => !ANCHORED_TEMPLATE_TOKEN.test(match[0]))
    .map((match): WorkflowProblem => ({
      code: 'unknown_template_token',
      message: `${match[0]} is not a known placeholder`,
      stepId,
      field
    }))
}

function stepProblems(
  stepId: string,
  step: WorkflowStep,
  definition: WorkflowDefinition,
  context: WorkflowValidationContext
): WorkflowProblem[] {
  switch (step.type) {
    case 'action':
      return [
        ...(definition.claimsIssue
          ? []
          : [{ code: 'also_runs_starts_work' as const, message: ALSO_RUNS_MESSAGE, stepId }]),
        ...actionProblems(stepId, step, context)
      ]
    case 'issue_action':
      return [
        ...templateProblems(stepId, 'issue_action.comment', step.comment),
        ...templateProblems(stepId, 'issue_action.file.title', step.file?.title),
        ...templateProblems(stepId, 'issue_action.file.description', step.file?.description)
      ]
    case 'notify':
      return templateProblems(stepId, 'notify.text', step.text)
    case 'condition':
    case 'wait':
      return []
  }
}

/**
 * Graph and reference checks over a parsed definition: dangling step references, loops, paths
 * that never end, unreachable steps, and everything that names a pipeline, repo, workstream or
 * bot. An empty result means the definition can be saved. Pure, so the editor can run it live.
 */
export function validateWorkflow(
  definition: WorkflowDefinition,
  context: WorkflowValidationContext
): WorkflowProblem[] {
  const problems = graphProblems(definition)
  for (const [stepId, step] of Object.entries(definition.steps)) {
    problems.push(...stepProblems(stepId, step, definition, context))
  }
  return problems
}

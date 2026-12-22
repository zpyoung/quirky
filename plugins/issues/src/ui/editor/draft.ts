import { isMap, isScalar, parseDocument, type Pair } from 'yaml'
import {
  validateWorkflow,
  type WorkflowValidationContext
} from '../../workflows/workflow-validation'
import {
  applyWorkflowPatchToYaml,
  locateWorkflowProblems,
  parseWorkflowYaml
} from '../../workflows/workflow-yaml'
import type {
  WorkflowDefinition,
  WorkflowProblem,
  WorkflowProblemCode
} from '../../workflows/workflow-types'

/** Checks that need only the definition itself; the rest need the host's pipelines, repos and bots. */
const DEFINITION_ONLY_PROBLEM_CODES: ReadonlySet<WorkflowProblemCode> = new Set([
  'unknown_step',
  'cycle',
  'no_path_to_end',
  'unreachable_step',
  'also_runs_starts_work',
  'unknown_template_token'
])

const NO_HOST_CONTEXT: WorkflowValidationContext = {
  isFolderProject: false,
  pipelines: [],
  repoIds: [],
  workstreams: [],
  bots: [],
  botsAvailable: true
}

export type WorkflowDraftEvaluation = {
  definition: WorkflowDefinition | null
  problems: WorkflowProblem[]
}

/** Reads a draft the way the host will, leaving the checks that need host data to the host. */
export function evaluateWorkflowDraft(id: string, yaml: string): WorkflowDraftEvaluation {
  const parsed = parseWorkflowYaml(id, yaml)
  if (!parsed.definition) {
    return { definition: null, problems: parsed.problems }
  }
  const graph = validateWorkflow(parsed.definition, NO_HOST_CONTEXT).filter((problem) =>
    DEFINITION_ONLY_PROBLEM_CODES.has(problem.code)
  )
  return {
    definition: parsed.definition,
    problems: [...parsed.problems, ...locateWorkflowProblems(yaml, graph)]
  }
}

function problemKey(problem: WorkflowProblem): string {
  return `${problem.code}|${problem.stepId ?? ''}|${problem.field ?? ''}`
}

export function mergeWorkflowProblems(
  local: readonly WorkflowProblem[],
  host: readonly WorkflowProblem[]
): WorkflowProblem[] {
  const seen = new Set(local.map(problemKey))
  return [...local, ...host.filter((problem) => !seen.has(problemKey(problem)))]
}

/** The `id:` a draft file declares, for a workflow that has no file name yet. */
export function readDraftWorkflowId(yaml: string): string | null {
  const match = /^id:\s*["']?([a-z0-9][a-z0-9_-]*)["']?\s*(?:#.*)?$/m.exec(yaml)
  return match?.[1] ?? null
}

/**
 * The file text after a canvas edit. Comments, ordering and inline style survive, including those
 * of a renamed or moved step.
 */
export function applyDefinitionToYaml(
  yaml: string,
  next: WorkflowDefinition,
  rename?: { from: string; to: string }
): string {
  let source = yaml
  if (rename) {
    const doc = parseDocument(source)
    const steps = doc.get('steps')
    if (doc.errors.length === 0 && isMap(steps)) {
      for (const { key } of steps.items) {
        if (isScalar(key) && key.value === rename.from) {
          key.value = rename.to
        }
      }
      source = doc.toString({ lineWidth: 0 })
    }
  }
  const patched = applyWorkflowPatchToYaml(source, next)
  const doc = parseDocument(patched)
  const steps = doc.get('steps')
  if (doc.errors.length > 0 || !isMap(steps)) {
    return patched
  }
  const order = Object.keys(next.steps)
  const rank = ({ key }: Pair): number => (isScalar(key) ? order.indexOf(String(key.value)) : -1)
  const ranks = steps.items.map(rank)
  if (ranks.every((value, index) => index === 0 || (ranks[index - 1] ?? -1) < value)) {
    return patched
  }
  steps.items.sort((a, b) => rank(a) - rank(b))
  return doc.toString({ lineWidth: 0 })
}

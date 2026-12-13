import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  validateWorkflow,
  type WorkflowValidationContext
} from '../../../../../shared/issues/workflows/workflow-validation'
import {
  locateWorkflowProblems,
  applyWorkflowPatchToYaml,
  parseWorkflowYaml
} from '../../../../../shared/issues/workflows/workflow-yaml'
import type {
  WorkflowDefinition,
  WorkflowProblem,
  WorkflowProblemCode
} from '../../../../../shared/issues/workflows/workflow-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { NEW_WORKFLOW_ID, readDraftWorkflowId } from './workflow-editor-model'
import { issueWorkflowsValidate } from '@/runtime/runtime-issue-workflows-client'
import type { IssueTarget } from '@/runtime/runtime-issues-client'

/** Checks that need only the definition itself; the rest need the host's pipelines, repos and bots. */
const DEFINITION_ONLY_PROBLEM_CODES: ReadonlySet<WorkflowProblemCode> = new Set([
  'unknown_step',
  'cycle',
  'no_path_to_end',
  'unreachable_step',
  'also_runs_starts_work',
  'unknown_template_token'
])

const HOST_VALIDATION_DELAY_MS = 400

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

/**
 * Reads a draft the way the host will: structural problems from the file, then the checks that
 * need no host data. Host-dependent checks (pipelines, repos, bots) come from `useHostProblems`.
 */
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

export type WorkflowDraft = {
  /** The slug, or the id a new workflow's file declares. */
  id: string
  yaml: string
  /** The definition the canvas draws: the file's own reading, or the last edit when the file no longer parses. */
  definition: WorkflowDefinition | null
  isDirty: boolean
  evaluation: WorkflowDraftEvaluation
  /** A canvas edit: patches the file text so comments and ordering survive. */
  applyDefinitionEdit: (next: WorkflowDefinition) => void
  /** A text edit: the canvas follows whatever the file now says. */
  setYaml: (next: string) => void
  /** Replaces the draft with `yaml` and marks it saved. */
  reset: (yaml: string) => void
}

/** Visual and YAML views over one draft file, kept in step the way the pipelines section keeps its form and YAML. */
export function useWorkflowDraft(slug: string | null, initialYaml: string): WorkflowDraft {
  const [yaml, setYamlState] = useState(initialYaml)
  const [edited, setEdited] = useState<WorkflowDefinition | null>(null)
  const [isDirty, setIsDirty] = useState(false)

  const id = slug ?? readDraftWorkflowId(yaml) ?? NEW_WORKFLOW_ID
  const evaluation = useMemo(() => evaluateWorkflowDraft(id, yaml), [id, yaml])
  const definition = evaluation.definition ?? edited

  const applyDefinitionEdit = useCallback((next: WorkflowDefinition) => {
    setEdited(next)
    setYamlState((current) => applyWorkflowPatchToYaml(current, next))
    setIsDirty(true)
  }, [])

  const setYaml = useCallback((next: string) => {
    setYamlState(next)
    setEdited(null)
    setIsDirty(true)
  }, [])

  const reset = useCallback((next: string) => {
    setYamlState(next)
    setEdited(null)
    setIsDirty(false)
  }, [])

  return { id, yaml, definition, isDirty, evaluation, applyDefinitionEdit, setYaml, reset }
}

/**
 * Asks the host for the problems only it can see, a moment after the draft stops changing.
 * `checking` is true until the answer for the current text arrives; a failed check yields no
 * problems, because saving validates on the host again.
 */
export function useHostProblems(options: {
  client: RuntimeClientTarget
  target: IssueTarget
  workflow: string
  yaml: string
  enabled: boolean
}): { problems: WorkflowProblem[]; checking: boolean } {
  const { client, target, workflow, yaml, enabled } = options
  const [answer, setAnswer] = useState<{ yaml: string; problems: WorkflowProblem[] } | null>(null)
  const latest = useRef(yaml)
  latest.current = yaml

  useEffect(() => {
    if (!enabled) {
      return undefined
    }
    const timer = setTimeout(() => {
      const settle = (problems: WorkflowProblem[]): void => {
        if (latest.current === yaml) {
          setAnswer({ yaml, problems })
        }
      }
      void issueWorkflowsValidate(client, { target, workflow, yaml })
        .then((result) => settle(result.problems))
        .catch(() => settle([]))
    }, HOST_VALIDATION_DELAY_MS)
    return () => clearTimeout(timer)
  }, [client, target, workflow, yaml, enabled])

  const current = answer?.yaml === yaml ? answer.problems : []
  return { problems: current, checking: enabled && answer?.yaml !== yaml }
}

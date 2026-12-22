import type { WorkflowDefinition } from '../../workflows/workflow-types'
import type { Option } from './dom'

/** What the host offers for start-work fields, with its reason for each list it could not fill. */
export type StartWorkOptions = {
  pipelines: readonly Option[]
  repos: readonly Option[]
  agents: readonly Option[]
  workstreams: readonly Option[]
  bots: readonly Option[]
  repoBases: ReadonlyMap<string, string>
  unavailable: Readonly<Record<string, string>>
}

export type InspectorContext = {
  definition: () => WorkflowDefinition
  change: (
    next: WorkflowDefinition,
    how?: { rebuild?: boolean; rename?: { from: string; to: string } }
  ) => void
  select: (key: string | null) => void
  /** A folder project has no branches, repos of its own or unmerged work to guard. */
  folder: boolean
  /** Null until the host answers, and when it cannot; those fields then take free text. */
  options: StartWorkOptions | null
  /** Criteria the reader added that have no value yet, so their rows stay on screen. */
  pendingCriteria: Set<string>
}

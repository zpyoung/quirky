import type { ChildTaskEvent, ChildTaskOutcome, ChildTasksView } from './child-tasks.js'

/** Fold each event in order from `null`, compare each outcome, then the view. */
export const CHILD_TASK_FIXTURES: {
  name: string
  steps: { event: ChildTaskEvent; outcome: ChildTaskOutcome }[]
  /** The fields of `describeChildTasks(tree)` the case is about. */
  view: Partial<ChildTasksView>
}[]

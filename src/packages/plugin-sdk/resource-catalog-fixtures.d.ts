import type { EligibleResource } from './resource-catalog.js'

/** What one task may use of a build provider, and what its owner kept to themselves. */
export const TASK_RESOURCES: {
  /** Read as it is when the agent asks. */
  onDemand: EligibleResource
  /** Allowed only as it was at one revision, and only in part. */
  frozen: EligibleResource & { at: { schema: number; epoch: string; revision: number } }
  /** Exists and is readable by the plugin, but is not on the task's list. */
  hidden: EligibleResource
  /** Must appear in nothing that the agent gets, including totals, errors and descriptions. */
  hiddenMarker: string
}

import { z } from 'zod'
import type { LaunchIntent } from './workflow-launch-ports'
import type { PinnedPlan, StepResource } from './workflow-run-types'

// Import accepts historical records. A live Workstreams v1 receipt is much narrower.
const id = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[^\s\p{Cc}\p{Cf}]+$/u)
const label = z.string().max(300)
export const workstreamResource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workstream'), workstreamId: id, label }),
  z.strictObject({ kind: z.literal('todo'), workstreamId: id, todoId: id, label })
])

// Workstreams adds "[ID] " in a 256-character label, or " · Orchestrator" in a 200-character title.
const TITLE_LIMIT = 180

/** Workstreams v1 is strict: it takes no nulls and none of the plan fields Issues keeps for itself. */
export function workstreamPlan(plan: PinnedPlan): Record<string, string> {
  const { action, workstreamId, orchestratorAgent, orchestratorModel, repoId, baseRef } = plan
  const fields = { action, workstreamId, orchestratorAgent, orchestratorModel, repoId, baseRef }
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) => (value === null ? [] : [[name, value]]))
  )
}

export function workstreamIntent(intent: LaunchIntent): { title: string } {
  return { title: intent.title.slice(0, TITLE_LIMIT) }
}

export function workstreamReference(resource: StepResource): string {
  const { label: _label, ...reference } = workstreamResource.parse(resource)
  return JSON.stringify(reference)
}

export function matchesWorkstream(
  plan: PinnedPlan,
  resource: StepResource,
  previous?: StepResource
): boolean {
  if (plan.action !== 'new_workstream' && plan.action !== 'feed_workstream') {
    return true
  }
  const matches =
    plan.action === 'new_workstream'
      ? resource.kind === 'workstream'
      : resource.kind === 'todo' &&
        'workstreamId' in resource &&
        resource.workstreamId === plan.workstreamId
  return matches && (!previous || workstreamReference(previous) === workstreamReference(resource))
}

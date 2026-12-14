import { z } from 'zod'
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

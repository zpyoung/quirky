import { z } from 'zod'
import { ObjectiveLandingBarSchema } from './contract-types'
import { ObjectiveDependencyProblemSchema } from './dependency-wait-types'
import { IdSchema } from './objective-action-base'
import type { ObjectiveAction } from './objective-actions'

export const ObjectiveActionNaturalKeySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('plan-revision'), dispatchId: IdSchema }).strict(),
  z.object({ kind: z.literal('plan-activation'), revisionId: IdSchema, digest: IdSchema }).strict(),
  z
    .object({
      kind: z.literal('implementer-report'),
      revisionId: IdSchema,
      taskKey: IdSchema,
      dispatchId: IdSchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('node-application'),
      revisionId: IdSchema,
      taskKey: IdSchema,
      dispatchId: IdSchema
    })
    .strict(),
  z
    .object({ kind: z.literal('check-attempt'), criterionId: IdSchema, contentIdentity: IdSchema })
    .strict(),
  z.object({ kind: z.literal('review-verdict'), dispatchId: IdSchema }).strict(),
  z
    .object({
      kind: z.literal('landing-evidence'),
      rung: ObjectiveLandingBarSchema,
      contentIdentity: IdSchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('commit-local-branch'),
      revisionId: IdSchema,
      fromContentIdentity: IdSchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('push-ref'),
      commitSha: IdSchema,
      remote: IdSchema,
      branch: IdSchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('open-hosted-review'),
      provider: z.enum(['github', 'gitlab']),
      branch: IdSchema,
      headSha: IdSchema
    })
    .strict(),
  z.object({ kind: z.literal('plan-amendment'), revisionId: IdSchema, digest: IdSchema }).strict(),
  z
    .object({ kind: z.literal('gate-attempt'), gateName: IdSchema, contentIdentity: IdSchema })
    .strict(),
  z.object({ kind: z.literal('plan-patch'), patchId: IdSchema }).strict(),
  z.object({ kind: z.literal('plan-review'), dispatchId: IdSchema }).strict(),
  z.object({ kind: z.literal('requirement-approval'), digest: IdSchema }).strict(),
  z.object({ kind: z.literal('ownership-approval'), digest: IdSchema }).strict(),
  z
    .object({
      kind: z.literal('suspended-task-decision'),
      operationId: IdSchema,
      problem: ObjectiveDependencyProblemSchema
    })
    .strict()
])
export type ObjectiveActionNaturalKey = z.infer<typeof ObjectiveActionNaturalKeySchema>

export function objectiveActionNaturalKey(
  action: ObjectiveAction
): ObjectiveActionNaturalKey | null {
  switch (action.kind) {
    case 'ingest-plan':
      return { kind: 'plan-revision', dispatchId: action.dispatchId }
    case 'activate-plan':
      return { kind: 'plan-activation', revisionId: action.revisionId, digest: action.digest }
    case 'ingest-report':
    case 'accept-report': {
      const { revisionId, taskKey, dispatchId } = action
      return { kind: 'implementer-report', revisionId, taskKey, dispatchId }
    }
    case 'apply-node': {
      const { revisionId, taskKey, dispatchId } = action
      return { kind: 'node-application', revisionId, taskKey, dispatchId }
    }
    case 'run-check':
    case 'skip-check': {
      const { criterionId, contentIdentity } = action
      return { kind: 'check-attempt', criterionId, contentIdentity }
    }
    case 'ingest-verdict':
    case 'skip-review':
      return { kind: 'review-verdict', dispatchId: action.dispatchId }
    case 'record-landing': {
      const { rung, contentIdentity } = action
      return { kind: 'landing-evidence', rung, contentIdentity }
    }
    case 'commit-local-branch': {
      const { revisionId, fromContentIdentity } = action
      return { kind: 'commit-local-branch', revisionId, fromContentIdentity }
    }
    case 'push-ref': {
      const { commitSha, remote, branch } = action
      return { kind: 'push-ref', commitSha, remote, branch }
    }
    case 'open-hosted-review': {
      const { provider, branch, headSha } = action
      return { kind: 'open-hosted-review', provider, branch, headSha }
    }
    case 'amend-plan':
      return { kind: 'plan-amendment', revisionId: action.revisionId, digest: action.patch.digest }
    case 'run-gate': {
      const { gateName, contentIdentity } = action
      return { kind: 'gate-attempt', gateName, contentIdentity }
    }
    case 'apply-plan-patch':
      return { kind: 'plan-patch', patchId: action.patchId }
    case 'ingest-plan-review':
      return { kind: 'plan-review', dispatchId: action.dispatchId }
    case 'approve-requirements':
      return { kind: 'requirement-approval', digest: action.digest }
    case 'approve-ownership':
      return { kind: 'ownership-approval', digest: action.digest }
    case 'resume-suspended-task': {
      const { operationId, problem } = action
      return { kind: 'suspended-task-decision', operationId, problem }
    }
    case 'dispatch-planner':
    case 'dispatch-node':
    case 'dispatch-reviewer':
    case 'dispatch-integrator':
    case 'dispatch-plan-review':
      return null
  }
}

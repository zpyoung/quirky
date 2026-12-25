import { botLauncher } from './workflow-bots'
import { workflowAttention } from './workflow-alerts'
import { workflowRepository } from './workflow-repository'
import type { Context, Lease } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { referenceOf, token } from '../issue-exchange'
import type { IssueStore } from '../issue-store'
import { digest } from '../profile.mjs'
import { projectIdentityFor } from '../issue-project-resolution'
import type { ProjectCatalog } from '../projects'
import type { LaunchResult, StartWorkLauncher, WorkflowRuntimePorts } from './workflow-launch-ports'
import type { WorkflowValidationContext } from './workflow-validation'
import { pipelineReceipt, pipelineResource, pipelineToken } from '../pipeline-contract'
import type { StepResource } from './workflow-row-schemas'
import { NEW_WORKSTREAM_PIPELINE_REASON } from './pipeline-selection'
import { workstreamIntent, workstreamPlan, workstreamResource } from './workflow-workstreams'
import type { WorkflowOrigin, PinnedPlan } from './workflow-run-types'
import { pinnedDefinition } from './workflow-plan'

const pipeline = z.strictObject({
  id: pipelineToken,
  valid: z.boolean(),
  definition: z
    .object({
      id: pipelineToken,
      name: z.string(),
      description: z.string(),
      defaultFor: z.array(z.string()),
      stages: z.array(
        z.looseObject({
          // Pipelines lets a stage ID hold spaces; one refused here hides every pipeline.
          id: z.string().min(1).max(64),
          gate: z.looseObject({ kind: pipelineToken, check: z.string().optional() })
        })
      )
    })
    .passthrough()
    .nullable()
})
const member = z.object({ id: token, name: z.string(), archived: z.boolean() })
const planning = z.object({
  workstreams: z.array(member),
  repos: z.array(z.object({ id: token, label: z.string(), baseRef: token.nullable() })),
  agent: token.nullable(),
  model: token.nullable(),
  branchPrefix: token
})
const status = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('running'), attention: z.string().nullable() }),
  z.strictObject({ state: z.literal('done'), prUrl: z.string().nullable() }),
  z.strictObject({ state: z.literal('failed'), reason: z.string() }),
  z.strictObject({ state: z.literal('gone') })
])
function workflowResults(
  resource: z.ZodType<StepResource>,
  code: z.ZodString,
  reason: z.ZodString
) {
  const attempt = z.number().int().positive()
  const found = z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('none') }),
    z.strictObject({
      state: z.literal('incomplete'),
      resource,
      attempt,
      status: status.optional()
    }),
    z.strictObject({
      state: z.literal('live'),
      resource,
      attempt,
      status: status.optional()
    }),
    z.strictObject({ state: z.literal('ended'), resource, attempt, status }),
    z.strictObject({ state: z.literal('unknown'), reason: z.string() })
  ])
  const launched = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('started'), resource }),
    z.strictObject({ status: z.literal('refused'), code, reason })
  ])
  return { found, launched }
}
const fromPipeline = workflowResults(pipelineResource, pipelineToken, z.string().max(512))
const fromWorkstream = workflowResults(workstreamResource, token, z.string().max(1000))
const provider = 'quirky.workstreams'
const pipelines = 'quirky.pipelines'

export async function workflowProviders(
  store: IssueStore,
  context: Pick<Context, 'requests' | 'repositoryReviews' | 'botItems'> & {
    jobs: Pick<Context['jobs'], 'verify'>
  },
  projectKey: string,
  catalog: ProjectCatalog,
  lease?: Lease
) {
  const db = store.connection()
  const check = async () => {
    if (db.isTransaction) {
      throw new Error('transaction_active')
    }
    if (lease) {
      await context.jobs.verify({ lease })
    }
  }
  const send = async (pluginKey: string, name: string, input: Record<string, unknown>) => {
    await check()
    const response = await context.requests.send({ pluginKey, name, version: 1, projectKey, input })
    await check()
    if (!response.available) {
      throw new Error(response.reason)
    }
    return response.result
  }
  const unavailable: Record<string, string> = {}
  const missing =
    <T>(fallback: T, ...names: string[]) =>
    (error: unknown) => {
      for (const name of names) {
        unavailable[name] = error instanceof Error ? error.message : String(error)
      }
      return fallback
    }
  const [library, plan, bots] = await Promise.all([
    send(pipelines, 'workflows.catalog', {})
      .then((data) => z.strictObject({ items: z.array(pipeline) }).parse(data).items)
      .catch(missing(null, 'pipelines')),
    send(provider, 'workflows.catalog', {})
      .then((data) => planning.parse(data))
      .catch(missing(null, 'repos', 'workstreams')),
    context.botItems.list({ projectKey }).catch(missing([], 'bots'))
  ])
  const repos = projectIdentityFor(projectKey, catalog)?.sourceRepoIds ?? []
  const repo = (id: string) =>
    repos.includes(id) ? plan?.repos.find((r) => r.id === id) : undefined
  const validation: WorkflowValidationContext = {
    isFolderProject: projectKey.startsWith('folder:'),
    pipelines: library ?? [],
    repoIds: repos,
    workstreams: plan?.workstreams ?? [],
    bots,
    botsAvailable: bots.length > 0
  }
  const launcher = (pluginKey: string): StartWorkLauncher => {
    const isPipeline = pluginKey === pipelines
    const { found, launched } = isPipeline ? fromPipeline : fromWorkstream
    // The engine uses run/step internally. Pipelines accepts a bounded token, stable across attempts.
    const keyFor = (key: string) => (isPipeline ? digest(JSON.stringify([projectKey, key])) : key)
    const identity = (origin: WorkflowOrigin) => ({
      origin: { ...origin, stepKey: keyFor(origin.stepKey) },
      operationId: digest(JSON.stringify([projectKey, origin.stepKey, origin.attempt]))
    })
    const wirePlan = (plan: PinnedPlan) => (isPipeline ? plan : workstreamPlan(plan))
    const wireResource = (resource: StepResource) =>
      (isPipeline ? pipelineResource : workstreamResource).parse(resource)
    const recover = async (origin: WorkflowOrigin, plan: PinnedPlan): Promise<LaunchResult> => {
      const { operationId } = identity(origin)
      const receipt = pipelineReceipt.parse(
        await send(pluginKey, 'operations.get', { operationId })
      )
      if (receipt.operationId !== operationId) {
        throw new Error('operation_mismatch')
      }
      if (receipt.status === 'committed' && receipt.reference.scopeId) {
        return {
          status: 'started',
          resource: {
            kind: 'one-off',
            workstreamId: receipt.reference.scopeId,
            label: (plan.pipelineName ?? receipt.reference.runId).slice(0, 300)
          }
        }
      }
      if (receipt.status === 'refused' && receipt.reason !== 'start_failed') {
        return { status: 'refused', code: 'refused', reason: receipt.reason ?? 'refused' }
      }
      throw new Error('outcome_unknown')
    }
    return {
      ...(isPipeline ? { recover } : {}),
      async find(stepKey) {
        return found.parse(await send(pluginKey, 'workflows.find', { stepKey: keyFor(stepKey) }))
      },
      async launch(plan, origin, issue, intent) {
        if (!lease || issue.projectKey !== projectKey) {
          throw new Error('scope_denied')
        }
        if (!isPipeline && plan.pipelineId) {
          return {
            status: 'refused',
            code: 'pipeline_unsupported',
            reason: NEW_WORKSTREAM_PIPELINE_REASON
          }
        }
        const reply = launched.parse(
          await send(pluginKey, 'workflows.launch', {
            plan: wirePlan(plan),
            ...identity(origin),
            intent: isPipeline ? intent : workstreamIntent(intent),
            brief: issue.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 300),
            tracker: { namespace: 'quirky.issues', ...referenceOf(issue) },
            ...(plan.pipelineId ? { definition: pinnedDefinition(db, plan) } : {})
          })
        )
        // Pipeline writes oneoff.start before workflow.step. A failure between those
        // receipts must not turn into a failed step and a fresh attempt.
        if (
          isPipeline &&
          reply.status === 'refused' &&
          ['launch_failed', 'start_failed'].includes(reply.reason)
        ) {
          throw new Error('outcome_unknown')
        }
        return reply
      },
      async resume(resource, plan, origin) {
        if (!lease) {
          throw new Error('scope_denied')
        }
        return launched.parse(
          await send(pluginKey, 'workflows.resume', {
            resource: wireResource(resource),
            plan: wirePlan(plan),
            ...identity(origin)
          })
        )
      },
      async status(resource) {
        return status.parse(
          await send(pluginKey, 'workflows.status', { resource: wireResource(resource) })
        )
      },
      describe(resource) {
        const id =
          resource.kind === 'bot-item'
            ? resource.itemId
            : resource.kind === 'todo'
              ? resource.todoId
              : resource.workstreamId
        return { label: resource.label, stop: { kind: resource.kind, id } }
      }
    }
  }
  const ports: WorkflowRuntimePorts = {
    worktreeRun: library ? launcher(pipelines) : null,
    newWorkstream: plan ? launcher(provider) : null,
    feedWorkstream: plan ? launcher(provider) : null,
    handToBot: bots.length ? botLauncher(context.botItems, bots, projectKey, lease, check) : null,
    planning: {
      repoLabel: async (id) => repo(id)?.label ?? null,
      baseRefFor: async ({ repoId }) => repo(repoId)?.baseRef ?? null,
      defaultOrchestrator: () => ({ agent: plan?.agent ?? null, model: plan?.model ?? null }),
      workstream: async (id) => plan?.workstreams.find((item) => item.id === id) ?? null,
      bot: async (id) => bots.find((bot) => bot.id === id) ?? null,
      branchPrefix: () => plan?.branchPrefix ?? 'quirky'
    },
    pipelines: {
      get: async (id) =>
        library?.find((item) => item.id === id) ?? { id, valid: false, definition: null },
      list: async () => library ?? [],
      onChanged: () => () => {}
    },
    lineageForActor: async () => null,
    attention: (scope) => workflowAttention(scope, projectKey),
    review: workflowRepository(context.repositoryReviews, projectKey, repos, check)
  }
  const listing = {
    pipelines: library ?? [],
    repos: repos.flatMap((id) => repo(id) ?? []),
    workstreams: plan?.workstreams ?? [],
    bots,
    unavailable
  }
  return { ports, validation, listing }
}

import type { Context, Lease } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { referenceOf, revision, token } from '../issue-exchange'
import type { IssueStore } from '../issue-store'
import { digest } from '../profile.mjs'
import { projectIdentityFor } from '../issue-project-resolution'
import type { ProjectCatalog } from '../projects'
import type {
  StartWorkLauncher,
  WorkflowRuntimePorts,
  ReviewProbeResult
} from './workflow-launch-ports'
import type { WorkflowValidationContext } from './workflow-validation'
import { StepResourceSchema as resource } from './workflow-row-schemas'
import { pinnedDefinition } from './workflow-plan'

const pipeline = z.object({
  id: token,
  valid: z.boolean(),
  definition: z
    .object({
      id: token,
      name: z.string(),
      description: z.string(),
      defaultFor: z.array(z.string()),
      stages: z.array(
        z.looseObject({ gate: z.looseObject({ kind: token, check: z.string().optional() }) })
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
const found = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({ state: z.literal('incomplete'), resource, attempt: revision }),
  z.strictObject({ state: z.literal('live'), resource, attempt: revision }),
  z.strictObject({ state: z.literal('ended'), resource, attempt: revision, status }),
  z.strictObject({ state: z.literal('unknown'), reason: z.string() })
])
const launched = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('started'), resource }),
  z.strictObject({ status: z.literal('refused'), code: token, reason: z.string() })
])
const provider = 'quirky.workstreams'
const pipelines = 'quirky.pipelines'

export async function workflowProviders(
  store: IssueStore,
  context: Context,
  projectKey: string,
  catalog: ProjectCatalog,
  lease?: Lease
) {
  const db = store.connection()
  const send = async (pluginKey: string, name: string, input: Record<string, unknown>) => {
    if (db.isTransaction) {
      throw new Error('transaction_active')
    }
    if (lease) {
      await context.jobs.verify({ lease })
    }
    const response = await context.requests.send({ pluginKey, name, version: 1, projectKey, input })
    if (!response.available) {
      throw new Error(response.reason)
    }
    return response.result
  }
  const [library, plan] = await Promise.all([
    send(pipelines, 'workflows.catalog', {})
      .then((data) => z.object({ items: z.array(pipeline) }).parse(data).items)
      .catch(() => null),
    send(provider, 'workflows.catalog', {})
      .then((data) => planning.parse(data))
      .catch(() => null)
  ])
  const repos = projectIdentityFor(projectKey, catalog)?.sourceRepoIds ?? []
  const repo = (id: string) =>
    repos.includes(id) ? plan?.repos.find((r) => r.id === id) : undefined
  const validation: WorkflowValidationContext = {
    isFolderProject: projectKey.startsWith('folder:'),
    pipelines: library ?? [],
    repoIds: repos,
    workstreams: plan?.workstreams ?? [],
    bots: [],
    botsAvailable: false
  }
  const launcher = (pluginKey: string): StartWorkLauncher => ({
    async find(stepKey) {
      return found.parse(await send(pluginKey, 'workflows.find', { stepKey }))
    },
    async launch(plan, origin, issue, intent) {
      if (!lease || issue.projectKey !== projectKey) {
        throw new Error('scope_denied')
      }
      const operationId = digest(JSON.stringify([projectKey, origin.stepKey, origin.attempt]))
      return launched.parse(
        await send(pluginKey, 'workflows.launch', {
          plan,
          origin,
          operationId,
          intent,
          brief: issue.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 300),
          tracker: { namespace: 'quirky.issues', ...referenceOf(issue) },
          ...(plan.pipelineId ? { definition: pinnedDefinition(db, plan) } : {})
        })
      )
    },
    async resume(resource, plan, origin) {
      if (!lease) {
        throw new Error('scope_denied')
      }
      return launched.parse(
        await send(pluginKey, 'workflows.resume', {
          resource,
          plan,
          origin,
          operationId: digest(JSON.stringify([projectKey, origin.stepKey, origin.attempt]))
        })
      )
    },
    async status(resource) {
      return status.parse(await send(pluginKey, 'workflows.status', { resource }))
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
  })
  const attention = (kind: string, body: unknown) => {
    const json = JSON.stringify(body)
    store.write(Date.now(), (scope) => {
      scope.db
        .prepare(
          'INSERT OR IGNORE INTO workflow_notices(project_key,id,kind,payload,created) VALUES(?,?,?,?,?)'
        )
        .run(projectKey, digest(JSON.stringify([projectKey, kind, json])), kind, json, scope.now)
    })
  }
  const unknown = (): ReviewProbeResult => ({
    state: 'unknown',
    reason: 'No review provider available'
  })
  const ports: WorkflowRuntimePorts = {
    worktreeRun: library ? launcher(pipelines) : null,
    newWorkstream: plan ? launcher(provider) : null,
    feedWorkstream: plan ? launcher(provider) : null,
    handToBot: null,
    planning: {
      repoLabel: async (id) => repo(id)?.label ?? null,
      baseRefFor: async ({ repoId }) => repo(repoId)?.baseRef ?? null,
      defaultOrchestrator: () => ({ agent: plan?.agent ?? null, model: plan?.model ?? null }),
      workstream: async (id) => plan?.workstreams.find((item) => item.id === id) ?? null,
      bot: async () => null,
      branchPrefix: () => plan?.branchPrefix ?? 'quirky'
    },
    pipelines: {
      get: async (id) =>
        library?.find((item) => item.id === id) ?? { id, valid: false, definition: null },
      list: async () => library ?? [],
      onChanged: () => () => {}
    },
    lineageForActor: async () => null,
    attention: {
      request: (message) => attention('request', message),
      resolve: (subject, outcome) => attention('resolve', { subject, outcome }),
      notify: (message) => attention('notify', message)
    },
    review: {
      byUrl: async () => unknown(),
      byBranch: async () => unknown(),
      containedInBase: async () => 'unknown',
      branchHead: async () => 'unknown'
    }
  }
  return { ports, validation }
}

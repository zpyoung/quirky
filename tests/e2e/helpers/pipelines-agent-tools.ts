import { readFileSync } from 'node:fs'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { z } from 'zod'
import type { FakeWorkstreamsProvider } from '../../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import {
  scopeStartWorkerParams,
  type ScopeStartWorkerRequest
} from '../../../plugins/pipelines/src/contracts/workstreams-scope-v1'
import type { GateExecutionPorts } from '../../../plugins/pipelines/src/gates/gate-evaluator'
import pipelines from '../../../plugins/pipelines/src/worker'

const manifest = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      provides: z.array(z.object({ handler: z.string() })),
      liveResources: z.array(z.object({ handler: z.string() }))
    })
  })
  .parse(JSON.parse(readFileSync('plugins/pipelines/quirky-plugin.json', 'utf8')))

/** What every agent started on a scope is asked, whoever asked for it. */
export function recordStarts(workstreams: FakeWorkstreamsProvider): ScopeStartWorkerRequest[] {
  const starts: ScopeStartWorkerRequest[] = []
  const handle = workstreams.handle.bind(workstreams)
  workstreams.handle = (projectKey, name, input) => {
    if (name === 'scope.startWorker') {
      starts.push(scopeStartWorkerParams.parse(input))
    }
    return handle(projectKey, name, input)
  }
  return starts
}

/** The one ID an agent's instructions name, or undefined when they name none. */
export function handoffIdIn({ prompt }: Pick<ScopeStartWorkerRequest, 'prompt'>) {
  const ids = new Set([...prompt.matchAll(/"handoffId":"([^"]+)"/g)].map(([, id]) => id))
  if (ids.size > 1) {
    throw new Error('The agent was given two IDs')
  }
  return [...ids][0]
}

/** The shipped Pipelines worker, called the way `quirky plugin call` calls it for an agent. */
export async function openPipelinesTools(options: {
  profile: string
  projectKey: string
  workstreams: FakeWorkstreamsProvider
  gates: GateExecutionPorts
}) {
  const { projectKey, workstreams, gates } = options
  const invoke = await preparePlugin(pipelines, [
    ...manifest.contributes.commands.map(({ id }) => id),
    ...manifest.contributes.provides.map(({ handler }) => handler),
    ...manifest.contributes.liveResources.map(({ handler }) => handler)
  ])
  const context = (kind: string, subject: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tools and the background job need only these host capabilities.
    ({
      invocation: { kind, subject, projectKeys: [projectKey] },
      profile: { directory: async () => ({ path: options.profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [projectKey],
          projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }],
          folders: [{ id: 'notes', name: 'Notes' }],
          worktrees: []
        })
      },
      agentUsage: { changes: async () => ({ items: [], cursor: null }) },
      jobs: { checkpoint: async () => undefined },
      executionSnapshots: { readState: gates.readWorkspaceState, run: gates.runSnapshot },
      requests: {
        send: async ({ name, input }: { name: string; input: unknown }) => ({
          available: true,
          result: workstreams.handle(projectKey, name, input)
        })
      }
    }) as unknown as Context
  return {
    tool: (name: string, input: Record<string, unknown>) =>
      invoke('tools.dispatch', context('cli', 'trusted-local:runtime'), {
        method: 'call',
        projectKey,
        name,
        input
      }),
    provide: (handler: string, input: Record<string, unknown>) =>
      invoke(handler, context('plugin', 'quirky.evaluations'), input),
    tick: () =>
      invoke('job.tick', context('job', 'tick'), { lease: { jobId: 'tick', token: 'lease' } })
  }
}

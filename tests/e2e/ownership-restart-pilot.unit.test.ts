import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { installExchange } from '../../plugins/issues/src/issue-exchange'
import { QUIRKY_KEY, fixtureCatalog } from '../../plugins/issues/src/issues-fixtures'
import {
  hotBugs,
  workflowHarness
} from '../../plugins/issues/src/workflows/workflow-engine-fixtures'
import { workflowProviders } from '../../plugins/issues/src/workflows/workflow-providers'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import pipelines from '../../plugins/pipelines/src/worker'
import workstreams from '../../plugins/workstreams/src/worker'
import { sendPluginRequest, verifyPluginRequest } from '../../src/main/plugins/plugin-requests'
import { shipped } from './helpers/ownership-plugin-host'

const RETRY_TREE = 'repo-quirky::/work/quirky-retry'
const catalog = () => {
  const { worktrees, ...rest } = fixtureCatalog()
  const [first] = worktrees
  return {
    ...rest,
    worktrees: [...worktrees, ...(first ? [{ ...first, id: RETRY_TREE }] : [])],
    approved: [QUIRKY_KEY],
    detached: []
  }
}
const PROVIDERS = { 'quirky.pipelines': pipelines, 'quirky.workstreams': workstreams }
type Request = Parameters<Context['requests']['send']>[0]

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

/** Pipelines and Workstreams as shipped, with only the host's agents and leases replaced. */
async function threeOwners() {
  const directory = mkdtempSync(join(tmpdir(), 'ownership-restart-'))
  cleanups.push(() => {
    pipelines.dispose?.()
    workstreams.dispose?.()
    rmSync(directory, { recursive: true, force: true })
  })
  const plugins = new Map(
    ['issues', 'pipelines', 'workstreams'].map((id) => [`quirky.${id}`, shipped(id, [QUIRKY_KEY])])
  )
  const workers = new Map<string, Awaited<ReturnType<typeof preparePlugin>>>()
  const start = async () => {
    for (const [key, plugin] of Object.entries(PROVIDERS)) {
      const contributes = plugins.get(key)?.manifest.contributes
      workers.set(
        key,
        await preparePlugin(plugin, [
          ...(contributes?.commands ?? []).map(({ id }) => id),
          ...(contributes?.provides ?? []).map(({ handler }) => handler),
          ...(contributes?.liveResources ?? []).map(({ handler }) => handler)
        ])
      )
    }
  }
  await start()
  const launched = vi.fn(async ({ agent }: { agent: string }) => ({
    status: 'started',
    sessionId: 'worker-1',
    surface: 'chat',
    agent,
    model: null,
    startedAt: new Date().toISOString()
  }))
  const context = (pluginKey: string, invocation: Context['invocation']) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch and recovery routes use only these supplied host capabilities.
    ({
      invocation,
      profile: {
        directory: async () => ({ path: join(directory, pluginKey), generation: 'current' })
      },
      projects: {
        catalog: async () => catalog()
      },
      executionSnapshots: {
        readState: async () => ({
          state: 'git',
          headOid: 'b'.repeat(40),
          dirty: false,
          dirtyPaths: [],
          activeSessions: 0,
          branch: 'main'
        })
      },
      sessions: { launch: launched, inspect: async () => ({ found: true, state: 'active' }) },
      executionLeases: {
        acquire: async (input: Record<string, unknown>) => ({ status: 'acquired', lease: input }),
        update: async (input: Record<string, unknown>) => ({ status: 'updated', lease: input }),
        release: async () => ({ released: true }),
        status: async () => ({ lease: null })
      },
      requests: {
        verify: async (request: unknown) => {
          const provider = plugins.get(pluginKey)
          return provider
            ? verifyPluginRequest(
                provider,
                request,
                (key) => plugins.get(key),
                () => true
              )
            : false
        },
        send: (request: Request) => send(pluginKey, request)
      }
    }) as unknown as Context
  const send = (from: string, request: Request) => {
    const caller = plugins.get(from)
    if (!caller) {
      throw new Error(`Missing plugin: ${from}`)
    }
    return sendPluginRequest(
      caller,
      request,
      (key) => plugins.get(key),
      () => true,
      async (provider) => ({
        commands: [],
        lastActivityAt: () => 0,
        deliverEvent: () => {},
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: () => {},
        onExit: () => {},
        invokeCommand: async (id, input, invocation) =>
          workers.get(provider.pluginKey)?.(id, context(provider.pluginKey, invocation), input)
      })
    )
  }
  return {
    send,
    launched,
    restart: async () => {
      pipelines.dispose?.()
      workstreams.dispose?.()
      await start()
    },
    runs: () => {
      const db = new PipelinesDb(join(directory, 'quirky.pipelines'))
      try {
        return new PipelineRunStore(db).history.listRuns(QUIRKY_KEY, { limit: 50 }).runs
      } finally {
        db.close()
      }
    }
  }
}

const WORKTREE = 'worktree:repo-quirky::/work/quirky'

/** Issues doesn't send a workspace, and Workstreams names no base branch, so a git launch needs both. */
function completeLaunch(request: Request, workspaceId = WORKTREE): Request {
  const { plan } = request.input
  return {
    ...request,
    input: { ...request.input, plan: { ...z.looseObject({}).parse(plan), workspaceId } }
  }
}
const catalogResult = z.looseObject({ repos: z.array(z.looseObject({})) })

it('resumes the launched run after a restart lost its reply, and a second retry loop would not', async () => {
  const owners = await threeOwners()
  const h = workflowHarness({ bind: false })
  installExchange(h.store.connection())
  const launches: Request[] = []
  const asked: string[] = []
  const send = async (request: Request) => {
    asked.push(request.name)
    if (request.name === 'workflows.launch') {
      const launch = completeLaunch(request)
      launches.push(launch)
      await owners.send('quirky.issues', launch)
      throw new Error('Issues stopped before the reply arrived')
    }
    const response = await owners.send('quirky.issues', request)
    if (!response.available || request.pluginKey !== 'quirky.workstreams') {
      return response
    }
    const { repos, ...rest } = catalogResult.parse(response.result)
    return {
      ...response,
      result: { ...rest, repos: repos.map((repo) => ({ ...repo, baseRef: 'main' })) }
    }
  }
  const { ports, validation } = await workflowProviders(
    h.store,
    {
      botItems: { list: async () => [], execute: async () => null },
      jobs: { verify: async () => ({ expiresAt: h.now() + 60_000 }) },
      repositoryReviews: { inspect: async () => ({ state: 'unknown' }) },
      requests: { verify: async () => false, send }
    },
    QUIRKY_KEY,
    catalog(),
    { jobId: 'workflow', token: 'lease' }
  )
  h.engine.bindPorts(ports)
  h.engine.setValidationContext(() => validation)
  h.saveWorkflow(hotBugs())
  await h.fileIssue('Crashes while saving', { priority: 'urgent' })
  await h.settle()
  const run = h.onlyRun()
  await h.approve(run.id)
  expect(h.detail(run.id).steps[0].state).toBe('reconciling')
  const [first] = owners.runs()
  expect(owners.runs()).toHaveLength(1)

  await owners.restart()
  asked.length = 0
  await h.engine.tick()
  expect(h.detail(run.id)).toMatchObject({
    state: 'active',
    steps: [{ resource: { kind: 'one-off', workstreamId: first?.scopeId } }]
  })
  expect(asked).not.toContain('workflows.launch')
  expect(launches).toHaveLength(1)
  expect(owners.runs()).toHaveLength(1)

  // What `ownership_plan` reports as competing: launching again under a new operation ID.
  const [launch] = launches
  if (!launch) {
    throw new Error('Expected one launch')
  }
  const retry = (operationId: string, workspaceId: string) => {
    const request = completeLaunch(launch, workspaceId)
    return owners.send('quirky.issues', { ...request, input: { ...request.input, operationId } })
  }
  expect(await retry('retry-same-workspace', WORKTREE)).toMatchObject({
    result: { status: 'refused', reason: 'Workspace already has an active one-off run.' }
  })
  expect(owners.runs()).toHaveLength(1)
  await retry('retry-new-workspace', `worktree:${RETRY_TREE}`)
  expect(owners.runs()).toHaveLength(2)
})

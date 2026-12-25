import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentUsageSample, Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  fixtureRun,
  RunHistoryFixture
} from '../../plugins/evaluations/src/contracts/run-history-fixture'
import evaluations from '../../plugins/evaluations/src/worker'
import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import {
  runsChangesResult,
  runsGetResult,
  runsListResult
} from '../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import pipelines from '../../plugins/pipelines/src/worker'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { sendPluginRequest } from '../../src/main/plugins/plugin-requests'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'

const project = 'project:digest'
const folder = 'folder:notes'
const cleanups: (() => void)[] = []
afterEach(() => {
  evaluations.dispose?.()
  pipelines.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function discovered(id: string, projectScopes: string[]): ValidDiscoveredPlugin {
  const manifest = pluginManifestSchema.parse(
    JSON.parse(
      readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8').replaceAll(
        '__FIRST_V2_HOST__',
        '2.0.0'
      )
    )
  )
  return {
    manifest,
    pluginKey: `quirky.${id}`,
    projectScopes,
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'current'
  }
}

const overviewSchema = z.object({
  observation: z.object({ provider: z.string(), observing: z.boolean() }),
  measures: z.object({
    runs: z.number(),
    stopped: z.number(),
    cost: z.object({
      totals: z.array(z.object({ currency: z.string(), micros: z.string() })),
      quality: z.string()
    })
  }),
  purposes: z.object({ delivery: z.number(), unlabelled: z.number() })
})

/** The two shipped workers joined by the host's own request routing and the shipped manifests. */
async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'evaluations-observation-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const plugins = new Map(
    [discovered('pipelines', [project, folder]), discovered('evaluations', [project, folder])].map(
      (plugin) => [plugin.pluginKey, plugin]
    )
  )
  const usage: AgentUsageSample[] = []
  const find = (key: string) => plugins.get(key)
  const context = (
    pluginKey: string,
    invocation: Context['invocation'],
    send?: Context['requests']['send'],
    checkpoint?: () => void
  ) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands exercised here use only these supplied host capabilities.
    ({
      invocation,
      profile: {
        directory: async () => ({ path: join(directory, pluginKey), generation: 'current' })
      },
      projects: {
        catalog: async () => ({
          approved: find(pluginKey)?.projectScopes ?? [],
          projects: [{ id: 'digest', displayName: 'Digest', sourceRepoIds: [] }],
          folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }]
        })
      },
      agentUsage: {
        changes: async ({ projectKey }: { projectKey: string }) => ({
          items: usage.filter((sample) => sample.projectKey === projectKey),
          cursor: null
        })
      },
      jobs: { checkpoint: vi.fn(checkpoint) },
      requests: { send }
    }) as unknown as Context

  const pipelinesManifest = discovered('pipelines', []).manifest.contributes
  const pipelinesInvoke = await preparePlugin(pipelines, [
    ...pipelinesManifest.commands.map(({ id }) => id),
    ...(pipelinesManifest.provides ?? []).map(({ handler }) => handler),
    ...(pipelinesManifest.liveResources ?? []).map(({ handler }) => handler)
  ])
  const evaluationsInvoke = await preparePlugin(
    evaluations,
    discovered('evaluations', []).manifest.contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
  const send: Context['requests']['send'] = (request) => {
    const caller = plugins.get('quirky.evaluations')
    if (!caller) {
      throw new Error('Expected Evaluations to be enabled')
    }
    return sendPluginRequest(
      caller,
      request,
      find,
      () => true,
      async (provider) => ({
        commands: [],
        lastActivityAt: () => 0,
        deliverEvent: () => {},
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: () => {},
        onExit: () => {},
        invokeCommand: (id, input, invocation) =>
          pipelinesInvoke(id, context(provider.pluginKey, invocation), input)
      })
    )
  }
  const asOwner = context(
    'quirky.evaluations',
    { kind: 'desktop', subject: 'owner', projectKeys: [project, folder] },
    send
  )
  const panel = (command: string, input: Record<string, unknown>) =>
    evaluationsInvoke(command, asOwner, input)

  const db = new PipelinesDb(join(directory, 'quirky.pipelines'))
  cleanups.unshift(() => db.close())
  const runs = new PipelineRunStore(db)
  const workstreams = new FakeWorkstreamsProvider()
  const engine = new PipelineEngine({
    runs,
    library: new DefinitionLibrary(db, { persistFiles: false }),
    scope: createFakeScopePort(workstreams),
    gates: {
      readWorkspaceState: async () => ({ state: 'folder', activeSessions: 0 }),
      runSnapshot: async () => {
        throw new Error('No check expected')
      }
    }
  })
  let scopes = 0
  const start = async (projectKey: string) => {
    const scopeId = `ws_${(scopes += 1)}`
    workstreams.seedScope({
      scopeId,
      projectKey,
      members: [
        {
          memberKey: 'app',
          workspaceId: 'folder:app',
          hostId: 'local',
          repoId: null,
          label: 'App',
          kind: 'folder',
          ownership: 'owned',
          remote: false
        }
      ]
    })
    return engine.apply(projectKey, {
      scopeId,
      pipelineId: 'feature',
      operationId: `start-${scopeId}`
    })
  }
  return {
    plugins,
    usage,
    engine,
    runs,
    start,
    panel,
    overview: async (projectKey: string) =>
      overviewSchema.parse(await panel('panel.read', { projectKey, view: 'overview', filter: {} })),
    tick: (changes: { answer?: typeof send; checkpoint?: () => void } = {}) =>
      evaluationsInvoke(
        'job.tick',
        context(
          'quirky.evaluations',
          { kind: 'job', subject: 'quirky.evaluations', projectKeys: [project, folder] },
          changes.answer ?? send,
          changes.checkpoint
        ),
        { lease: { jobId: 'evaluations.follow', token: 'lease' } }
      )
  }
}

it('follows real Pipelines runs in the background and prices one that finished before its usage arrived', async () => {
  const host = await setup()
  const run = await host.start(project)
  await host.start(folder)
  await host.tick()
  expect(await host.overview(project)).toMatchObject({
    observation: { provider: 'ok' },
    measures: { runs: 1, stopped: 0, cost: { quality: 'unavailable' } },
    purposes: { delivery: 0, unlabelled: 1 }
  })
  expect(await host.overview(folder)).toMatchObject({ measures: { runs: 1 } })

  const launched = await host.engine.launchStageWorker(project, {
    runId: run.runId,
    stageId: 'discovery',
    memberKey: 'app',
    role: 'work',
    operationId: 'launch',
    enabledAgents: [{ agent: 'claude', isStructuredNativeChat: true }]
  })
  if (launched.status !== 'started') {
    throw new Error('Expected the stage worker to start')
  }
  await host.engine.stopRun(project, run.runId, 'stopped')
  await host.panel('panel.sync', { projectKey: project })
  host.usage.push({
    sampleId: 'late',
    cursor: 'late',
    sessionId: launched.sessionId,
    projectKey: project,
    workspaceId: 'folder:app',
    agent: 'claude',
    model: null,
    revision: 1,
    capturedAt: Date.now(),
    micros: '4500',
    currency: 'USD',
    quality: 'reported'
  })
  expect(await host.panel('panel.sync', { projectKey: project, full: true })).toEqual({
    state: 'ok',
    complete: true
  })

  expect(await host.overview(project)).toMatchObject({
    measures: {
      runs: 1,
      stopped: 1,
      cost: { totals: [{ currency: 'USD', micros: '4500' }], quality: 'reported' }
    }
  })
  expect(
    await host.panel('panel.read', { projectKey: project, view: 'run', runId: run.runId })
  ).toMatchObject({
    run: {
      scopeId: run.scopeId,
      detailState: 'loaded',
      definition: { digest: run.definitionDigest }
    },
    stages: expect.arrayContaining([
      expect.objectContaining({
        stageId: 'discovery',
        cost: { currency: 'USD', micros: '4500', quality: 'reported' },
        sessions: [expect.objectContaining({ sessionId: launched.sessionId, role: 'work' })]
      })
    ])
  })
})

it('keeps what it stored when access is revoked or Pipelines is off, and never blocks a run', async () => {
  const host = await setup()
  await host.start(project)
  await host.panel('panel.sync', { projectKey: project })

  host.plugins.set('quirky.pipelines', discovered('pipelines', [folder]))
  expect(await host.panel('panel.sync', { projectKey: project })).toMatchObject({
    state: 'access_denied'
  })
  host.plugins.delete('quirky.pipelines')
  expect(await host.panel('panel.sync', { projectKey: project })).toMatchObject({
    state: 'not_enabled'
  })
  expect(await host.overview(project)).toMatchObject({
    observation: { provider: 'not_enabled' },
    measures: { runs: 1 }
  })

  host.plugins.set('quirky.pipelines', discovered('pipelines', [project, folder]))
  await host.panel('panel.action', { projectKey: project, action: 'pause' })
  const run = await host.start(project)
  await host.tick()
  expect(await host.overview(project)).toMatchObject({
    observation: { observing: false },
    measures: { runs: 1 }
  })
  await host.engine.stopRun(project, run.runId, 'stopped')
  expect(host.runs.getRun(project, run.runId)?.status).toBe('stopped')

  await host.panel('panel.action', { projectKey: project, action: 'resume' })
  await host.panel('panel.sync', { projectKey: project })
  expect(await host.overview(project)).toMatchObject({ measures: { runs: 2, stopped: 1 } })

  host.plugins.set('quirky.evaluations', discovered('evaluations', [folder]))
  await expect(host.overview(project)).rejects.toThrow('scope_denied')
})

it('counts everything the job waits for against its time, and tries no project it has too little time for', async () => {
  const host = await setup()
  vi.useFakeTimers({ toFake: ['Date'] })
  cleanups.push(() => vi.useRealTimers())
  const late = (ms: number) => () => {
    vi.setSystemTime(Date.now() + ms)
  }

  await host.tick({ checkpoint: late(25_000) })
  expect(await host.overview(project)).toMatchObject({ observation: { provider: 'unchecked' } })

  await host.tick({
    checkpoint: late(23_800),
    answer: async () => {
      await new Promise((resolve) => setTimeout(resolve, 700))
      return { available: false, reason: 'not_enabled' }
    }
  })
  for (const projectKey of [project, folder]) {
    expect(await host.overview(projectKey)).toMatchObject({
      observation: { provider: 'not_enabled' }
    })
  }
})

it('tests the plugin against answers that Pipelines version 1 could give', async () => {
  const fixture = new RunHistoryFixture()
  fixture.commit(project, fixtureRun('run-1'))
  const ask = async (name: string, input: Record<string, string | number> = {}) => {
    const response = await fixture.send({
      pluginKey: 'quirky.pipelines',
      version: 1,
      projectKey: project,
      name,
      input
    })
    return response.available ? response.result : null
  }
  runsListResult.parse(await ask('runs.list'))
  runsGetResult.parse(await ask('runs.get', { runId: 'run-1' }))
  runsChangesResult.parse(await ask('runs.changes'))
})

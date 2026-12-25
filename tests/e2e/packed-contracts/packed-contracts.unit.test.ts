import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OWNERSHIP_FIXTURE_MAP } from '@quirky/plugin-sdk/ownership-fixtures'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  FOLDER_PROJECT,
  GIT_PROJECT,
  PAIRED_DEVICE,
  recoveryHosts,
  type PluginRecoveryHost
} from '../recovery/plugin-recovery-host'
import {
  approveIssueWork,
  callWorkstreams,
  createPipeline,
  offerIssueWork,
  orchestratorSaved,
  readIssueRun,
  runIssuesJob
} from '../recovery/plugin-work-routes'
import type { PackedRelease } from '../recovery/plugin-worker-bundles'
import { countWork, readWorkstreams } from '../recovery/work-counters'
import { CALLER_WORKFLOWS, type CallerWorkflow } from './caller-workflows'
import { contractProblems, unansweredRoutes, UNCALLED_ROUTES } from './contract-routes'
import { otherVersion, packedFixture, packedReleases } from './packed-releases'

const openHost = recoveryHosts()
const runs = z.object({ runs: z.array(z.looseObject({ runId: z.string() })) })
const observed = z.object({ observedRuns: z.number() })
const proposedMaps = z.object({
  maps: z.array(z.object({ memberKey: z.string(), digest: z.string() })).length(1)
})

const base = mkdtempSync(join(tmpdir(), 'quirky-packed-contracts-'))
let releases: Map<string, PackedRelease>
let ownershipConsumer: PackedRelease

beforeAll(async () => {
  releases = await packedReleases(base)
  ownershipConsumer = await packedFixture(base, 'ownership-consumer')
}, 120_000)
afterAll(() => rmSync(base, { recursive: true, force: true }))

function packed(key: string): PackedRelease {
  const release = releases.get(key)
  if (!release) {
    throw new Error(`${key} was not packed`)
  }
  return release
}

/** No Evaluations or Ownership: work has to start and finish without either. */
const workPlugins = (pipelines = packed('quirky.pipelines')) => [
  packed('quirky.issues'),
  pipelines,
  packed('quirky.workstreams')
]

const manifests = () => [...releases.values()].map(({ manifest }) => manifest)

const answers = (host: PluginRecoveryHost, since = 0) => [
  ...new Set(
    host.requests
      .slice(since)
      .map(({ consumer, route, outcome }) => `${consumer} -> ${route}: ${outcome}`)
  )
]

async function prove(host: PluginRecoveryHost, workflow: CallerWorkflow): Promise<void> {
  const step = await workflow.run(host)
  expect(unansweredRoutes(workflow.routes, host.requests)).toEqual([])
  const { runsCreated, sessionsStarted } = countWork(host, workflow.projectKey)
  expect({ step, runsCreated, sessionsStarted }).toEqual(workflow.ends)
}

describe('packed plugins declare routes that fit together', () => {
  it('serves every request, allows its caller and has a caller for every handler', () => {
    expect(contractProblems(manifests(), UNCALLED_ROUTES)).toEqual([])
  })

  it('rejects a provider that dropped its only shared version, not one that lacks the newest', () => {
    const serving = (keep: (route: { name: string; version: number }) => boolean) =>
      contractProblems([
        packed('lab.run-history').manifest,
        packed('quirky.evaluations').manifest,
        otherVersion(packed('quirky.pipelines'), { provides: keep }).manifest
      ]).filter((problem) => problem.includes('incompatible'))

    // Evaluations makes cases from runs only with version 2, and asks for an update without it.
    expect(serving(({ version }) => version === 1)).toEqual([
      'quirky.evaluations: quirky.pipelines artifacts.get@2 is incompatible',
      'quirky.evaluations: quirky.pipelines runs.evidence@2 is incompatible',
      'quirky.evaluations: quirky.pipelines runs.snapshot@2 is incompatible'
    ])
    expect(serving(({ name, version }) => name !== 'runs.list' || version === 2)).toEqual([
      'lab.run-history: quirky.pipelines runs.list@1 is incompatible'
    ])
  })

  it('rejects a handler nobody calls, a caller left out, a missing provider or second hop and an old exception', () => {
    const pipelines = packed('quirky.pipelines').manifest
    const { contributes } = pipelines
    const changed = {
      ...pipelines,
      contributes: {
        ...contributes,
        requests: [
          ...(contributes.requests ?? []).filter(({ name }) => name !== 'scope.startWorker'),
          { pluginKey: 'quirky.workstream', name: 'scope.startWorker', version: 1 }
        ],
        provides: [
          ...(contributes.provides ?? []).map((route) =>
            route.name === 'workflows.launch'
              ? { ...route, consumers: ['quirky.workstreams'] }
              : route
          ),
          { ...contributes.provides![0]!, name: 'runs.compare', version: 1 }
        ]
      }
    }
    const others = manifests().filter((manifest) => manifest !== pipelines)
    const problems = contractProblems(
      [...others, changed],
      [...UNCALLED_ROUTES, { route: 'quirky.pipelines runs.list@1', reason: 'Has callers now.' }]
    )

    expect(problems).toEqual(
      expect.arrayContaining([
        'quirky.pipelines runs.compare@1: no packed plugin calls this handler',
        'quirky.issues: quirky.pipelines workflows.launch@1 is not_a_consumer',
        'quirky.pipelines: quirky.workstream scope.startWorker@1 is not_enabled',
        'quirky.pipelines runs.list@1: remove the exception, it no longer applies'
      ])
    )
    expect(problems.join('\n')).toContain(
      'quirky.workstreams scope.startWorker@1, which its provider never asks for'
    )
  })
})

describe('a caller reaches its handlers through packed plugins', () => {
  it.each(CALLER_WORKFLOWS)('$name', async (workflow) => {
    const host = await openHost('packed', workPlugins())
    await prove(host, workflow)
    const refused = host.requests
      .filter(({ outcome }) => outcome !== 'answered')
      .map(({ consumer, route }) => `${consumer} -> ${route}`)
    expect([...new Set(refused)]).toEqual(workflow.refused ? [workflow.refused.route] : [])
  })

  it('fails for a route the path never reaches', async () => {
    const host = await openHost('packed', workPlugins())
    const [workflow] = CALLER_WORKFLOWS
    const unused = 'quirky.issues -> quirky.pipelines runs.compare@1'
    await workflow!.run(host)
    expect(unansweredRoutes([...workflow!.routes, unused], host.requests)).toEqual([unused])
  })

  it('fails when the provider keeps its version number and changes its answer', async () => {
    const renamedField = otherVersion(packed('quirky.pipelines'), {
      register: `(registry, id, handler) =>
        registry.command(id, id !== 'provide.workflows.catalog' ? handler : async (...call) => {
          const { items } = await handler(...call)
          return { items: items.map(({ valid, ...item }) => ({ ...item, usable: valid })) }
        })`
    })
    const host = await openHost('packed', workPlugins(renamedField))
    await expect(prove(host, CALLER_WORKFLOWS[0]!)).rejects.toThrow()
    // The route itself answered, so only the changed answer can have stopped it.
    expect(new Set(host.requests.map(({ outcome }) => outcome))).toEqual(new Set(['answered']))
    expect(countWork(host, FOLDER_PROJECT)).toMatchObject({ runsCreated: 0, sessionsStarted: 0 })
  })
})

describe('older and newer callers read the same run', () => {
  it.each([
    { provider: 'both versions', served: undefined, list: 'runs.list@2: answered' },
    { provider: 'only version 1', served: 1, list: 'runs.list@1: answered' }
  ])('from a provider that serves $provider', async ({ served, list }) => {
    const current = packed('quirky.pipelines')
    const pipelines = served
      ? otherVersion(current, {
          provides: ({ version }) => version === served,
          register: `(registry, id, handler) =>
            id.startsWith('provide.v2.') || registry.command(id, handler)`
        })
      : current
    const host = await openHost('packed', [
      ...workPlugins(pipelines),
      packed('quirky.evaluations'),
      packed('lab.run-history')
    ])
    await CALLER_WORKFLOWS[0]!.run(host)

    expect(
      await host.invoke('evaluations', 'panel.sync', { projectKey: FOLDER_PROJECT })
    ).toMatchObject({ state: 'ok', complete: true })
    const overview = await host.invoke('evaluations', 'panel.read', {
      projectKey: FOLDER_PROJECT,
      view: 'overview',
      filter: {}
    })
    expect(observed.parse(overview).observedRuns).toBe(1)
    const history = await host.invoke('lab.run-history', 'panel.list', {
      projectKey: FOLDER_PROJECT
    })
    expect(runs.parse(history).runs).toHaveLength(1)
    expect(answers(host)).toEqual(
      expect.arrayContaining([
        `quirky.evaluations -> quirky.pipelines ${list}`,
        'lab.run-history -> quirky.pipelines runs.list@1: answered'
      ])
    )
  })
})

describe('a provider the owner takes away', () => {
  it.each([
    {
      change: 'revoked',
      outcome: 'not_enabled',
      state: 'not_enabled',
      take: (host: PluginRecoveryHost) => host.grant('pipelines', [])
    },
    {
      change: 'granted to another project',
      outcome: 'scope_denied',
      state: 'access_denied',
      take: (host: PluginRecoveryHost) => host.grant('pipelines', [GIT_PROJECT])
    },
    {
      change: 'removed',
      outcome: 'not_enabled',
      state: 'not_enabled',
      take: (host: PluginRecoveryHost) => host.remove('pipelines')
    }
  ])('$change starts nothing and is never read as an empty result', async (scenario) => {
    const { change, outcome, state, take } = scenario
    const host = await openHost('packed', [...workPlugins(), packed('quirky.evaluations')])
    await createPipeline(host, FOLDER_PROJECT)
    const { offerId } = await offerIssueWork(host, FOLDER_PROJECT, { action: 'worktree_run' })
    await approveIssueWork(host, offerId)
    await take(host)
    const since = host.requests.length

    await runIssuesJob(host)
    const sync = await host.invoke('evaluations', 'panel.sync', { projectKey: FOLDER_PROJECT })
    expect(sync).toEqual({ state, complete: false })
    expect(answers(host, since)).toEqual(
      expect.arrayContaining([
        `quirky.issues -> quirky.pipelines workflows.catalog@1: ${outcome}`,
        `quirky.evaluations -> quirky.pipelines runs.changes@1: ${outcome}`
      ])
    )
    expect(countWork(host, FOLDER_PROJECT)).toMatchObject({ runsCreated: 0, sessionsStarted: 0 })
    expect((await readIssueRun(host, FOLDER_PROJECT)).step).toBe('failed')

    if (change !== 'removed') {
      await host.grant('pipelines', [FOLDER_PROJECT, GIT_PROJECT])
      await runIssuesJob(host)
      expect(
        await host.invoke('evaluations', 'panel.sync', { projectKey: FOLDER_PROJECT })
      ).toEqual({ state: 'ok', complete: true })
      // The refused approval is spent. Granting again doesn't start its work.
      expect(countWork(host, FOLDER_PROJECT)).toMatchObject({ runsCreated: 0, sessionsStarted: 0 })
    }
  })
})

it('answers an ownership lookup as denied or unavailable, never as clear', async () => {
  const host = await openHost('packed', [packed('quirky.ownership'), ownershipConsumer])
  const ask = (more = {}) =>
    host.invoke('lab.ownership-consumer', 'ask', {
      version: 1,
      memberKey: 'notes',
      commit: null,
      changes: [
        { id: 'save', behavior: null, paths: ['save.ts'], contracts: [], newMechanism: null }
      ],
      ...more
    })
  const result = (value: object) => ({ available: true, result: { version: 1, ...value } })
  expect(await ask()).toEqual(result({ status: 'denied' }))

  writeFileSync(
    join(host.profile, 'folders', 'notes', 'map.json'),
    JSON.stringify(OWNERSHIP_FIXTURE_MAP)
  )
  await host.invoke('ownership', 'tools.dispatch', {
    method: 'call',
    projectKey: FOLDER_PROJECT,
    name: 'ownership_map_propose',
    input: { path: 'map.json', workspaceId: FOLDER_PROJECT }
  })
  const [map] = proposedMaps.parse(
    await host.invoke('ownership', 'panel.read', { projectKey: FOLDER_PROJECT })
  ).maps
  await host.invoke('ownership', 'panel.action', {
    projectKey: FOLDER_PROJECT,
    change: { action: 'map.accept', ...map }
  })
  // A folder has no commit to compare the map with.
  expect(await ask()).toEqual(result({ status: 'unavailable', reason: 'baseline_unread' }))
  expect(await ask({ later: true })).toEqual(
    result({ status: 'unavailable', reason: 'malformed_query' })
  )

  await host.grant('ownership', [GIT_PROJECT])
  await expect(ask()).rejects.toThrow('scope_denied')
  await host.remove('ownership')
  expect(await ask()).toEqual({ available: false, reason: 'not_enabled' })
})

it.each([
  { from: 'this machine', caller: undefined },
  { from: 'a paired client', caller: { kind: 'paired-device', subject: PAIRED_DEVICE } as const }
])('starts a Workstream directly from $from with no other plugin installed', async ({ caller }) => {
  const host = await openHost('packed', [packed('quirky.workstreams')])
  const created = await callWorkstreams(
    host,
    GIT_PROJECT,
    'workstreams_create',
    { operationId: 'direct-1', name: 'Direct', goal: 'Fix it', launchOrchestrator: true },
    caller
  )
  expect(created).toMatchObject({ ok: true, value: { name: 'Direct', status: 'active' } })
  await orchestratorSaved(host, GIT_PROJECT)
  expect(readWorkstreams(host, GIT_PROJECT)).toMatchObject([
    { orchestratorSessionId: expect.any(String) }
  ])
  expect(host.agents.sessions.size).toBe(1)
  expect(host.requests).toEqual([])
})

// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { runsGetResult } from '../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import { runsEvidenceResult } from '../../plugins/pipelines/src/contracts/pipelines-exports-v2'
import {
  rechecksReportResult,
  runsRechecksResult
} from '../../plugins/pipelines/src/contracts/pipelines-rechecks-v1'
import plugin from '../../plugins/pipelines/src/worker'
import { WorkstreamCoordination } from '../../plugins/workstreams/src/domain/workstream-coordination'
import { WorkstreamDecisions } from '../../plugins/workstreams/src/domain/workstream-decisions'
import { WorkstreamLifecycle } from '../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from '../../plugins/workstreams/src/providers/scope-provider'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import type { StructuredAgentSessionHost } from '../../src/main/native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../src/main/native-chat/agent-session-wire/structured-agent-session-registry'
import { dispatchScopedAgentUsage } from '../../src/main/plugins/plugin-agent-usage'
import { agentUsageOwner } from '../../src/main/plugins/plugin-agent-usage-owner'
import type { QuirkyRuntimeService } from '../../src/main/runtime/quirky-runtime'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'
import { openPipelinesPanel } from './helpers/pipelines-panel-document'

const manifest = pluginManifestSchema.parse(
  JSON.parse(
    readFileSync('plugins/pipelines/quirky-plugin.json', 'utf8').replaceAll(
      '__FIRST_V2_HOST__',
      '2.0.0'
    )
  )
)
const projectKey = 'project:shop'
const worktreeId = 'web::/w/web'
const head = 'a'.repeat(40)
const T0 = Date.parse('2026-12-24T10:00:00.000Z')
const minutes = (count: number) => T0 + count * 60_000
const cleanups: (() => void)[] = []

afterEach(() => {
  plugin.dispose?.()
  setStructuredAgentSessionHost(null)
  document.body.innerHTML = ''
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

type Turn = { usd: number; at: number; revision: number }

/** The host's saved chats, read by the host's own usage reader. */
function agentChats() {
  const chats = new Map<string, Map<string, Turn>>()
  const host = {
    deps: {
      store: {
        listRecords: () =>
          [...chats.keys()].map((sessionId) => ({
            sessionId,
            provider: 'claude',
            location: {
              executionHostId: 'local',
              workspaceKind: 'git',
              workspaceId: worktreeId
            }
          }))
      }
    },
    journalSnapshot: async (sessionId: string) => ({
      items: [...(chats.get(sessionId) ?? [])].map(([itemId, turn]) => ({
        itemId,
        revision: turn.revision,
        body: {
          kind: 'turn',
          turnId: itemId,
          state: 'completed',
          contextUsage: { sessionCost: { usd: turn.usd, capturedAt: turn.at } }
        }
      }))
    })
  }
  // SAFETY: the usage reader uses only the session list and journals.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  return {
    chats,
    /** Sets what the agent said its session has cost so far, on the given turn. */
    reports: (sessionId: string, turnId: string, usd: number, at: number) => {
      const turns = chats.get(sessionId) ?? new Map<string, Turn>()
      turns.set(turnId, { usd, at, revision: (turns.get(turnId)?.revision ?? 0) + 1 })
      chats.set(sessionId, turns)
    }
  }
}

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'pipeline-run-history-'))
  const db = new WorkstreamsDb(':memory:')
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const { chats, reports } = agentChats()
  const catalog: Context['projects']['catalog'] = async () => ({
    approved: [projectKey],
    detached: [],
    projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: ['web'] }],
    folders: [],
    repos: [{ id: 'web', projectGroupId: null }],
    groups: [],
    worktrees: [{ id: worktreeId, repoId: 'web', projectId: 'shop' }]
  })
  let launched = 0
  const launch: Context['sessions']['launch'] = async (input) => ({
    status: 'started',
    sessionId: `sess-${++launched}`,
    surface: 'chat',
    agent: input.agent,
    model: 'sonnet',
    startedAt: new Date(minutes((launched - 1) * 10)).toISOString()
  })
  const lifecycle = new WorkstreamLifecycle(db, {})
  const provider = new WorkstreamsScopeProvider(
    db,
    lifecycle,
    new WorkstreamCoordination(db, {}),
    new WorkstreamDecisions(db, {
      ownerApprovals: {
        submit: async ({ correlationId }) => ({
          status: 'pending',
          approvalId: `approval:${correlationId}`,
          correlationId
        }),
        withdraw: async () => ({ withdrawn: true }),
        changes: async () => ({ items: [], cursor: null })
      }
    }),
    {
      // SAFETY: stage workers use only launch and stop.
      sessions: {
        launch,
        stop: async () => ({ status: 'stopped' })
      } as unknown as Context['sessions']
    }
  )
  const send: Context['requests']['send'] = async ({ name, input, projectKey: key }) => {
    const answer = async (): Promise<unknown> => {
      switch (name) {
        case 'scope.acquire':
          return provider.acquire(key, 'quirky.pipelines', input)
        case 'scope.get':
          return provider.get(key, input)
        case 'scope.changes':
          return provider.changes(key, input)
        case 'scope.report':
          return provider.report(key, input)
        case 'scope.release':
          return provider.release(key, input)
        case 'scope.requestDecision':
          return provider.requestDecision(key, input)
        case 'scope.startWorker':
          return provider.startWorker(key, input)
        case 'inputs.open':
          return { ok: true, value: { status: 'expired' } }
        case 'scope.list':
          return { items: [] }
        default:
          throw new Error(`Unexpected request: ${name}`)
      }
    }
    return { available: true, result: z.record(z.string(), z.unknown()).parse(await answer()) }
  }
  const check = { exitCode: 0, stderr: '' }
  const workspace = { head }
  // SAFETY: the usage reader asks the runtime only for its projects.
  const runtime = {
    listProjects: () => [{ id: 'shop', sourceRepoIds: ['web'] }]
  } as unknown as QuirkyRuntimeService
  const installed = {
    manifest,
    pluginKey: 'quirky.pipelines',
    projectScopes: [projectKey],
    rootDir: directory,
    isDev: false,
    contentHash: null,
    consentFingerprint: 'consent',
    generation: 'current'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker commands exercised here use only these host capabilities.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: directory, generation: 'current' }) },
    projects: { catalog },
    requests: { send },
    availability: { check: async () => ({ available: true }) },
    jobs: { checkpoint: vi.fn() },
    agentUsage: {
      changes: (input: unknown) =>
        dispatchScopedAgentUsage(
          installed,
          'agentUsage.changes',
          input,
          agentUsageOwner(runtime),
          () => {}
        )
    },
    executionSnapshots: {
      supportsScopeReads: true,
      supportsScopeExecution: true,
      run: async () => ({
        status: 'completed',
        timedOut: false,
        stdout: '',
        headBefore: workspace.head,
        headAfter: workspace.head,
        sourceChanged: false,
        durationMs: 5,
        ...check
      }),
      readState: async () => ({
        state: 'git',
        headOid: workspace.head,
        dirty: false,
        dirtyPaths: [],
        branch: 'feat/cart',
        activeSessions: 0
      })
    }
  } as unknown as Context
  const start = () =>
    preparePlugin(plugin, [
      ...manifest.contributes.commands.map((command) => command.id),
      ...(manifest.contributes.provides ?? []).map((provided) => provided.handler),
      ...(manifest.contributes.liveResources ?? []).map((resource) => resource.handler)
    ])
  let invoke = await start()
  const call = async (name: string, input: Record<string, unknown>) =>
    z
      .object({ value: z.unknown() })
      .parse(await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input }))
      .value
  const provide = (name: string, input: Record<string, unknown>) =>
    invoke(
      name,
      {
        ...context,
        invocation: { kind: 'plugin', subject: 'quirky.evaluations', projectKeys: [projectKey] }
      },
      input
    )
  return {
    chats,
    reports,
    check,
    workspace,
    call,
    provide,
    lifecycle,
    command: (name: string, input: unknown) => invoke(name, context, input),
    act: (action: string, payload: Record<string, unknown>) =>
      invoke('panel.action', context, { projectKey, action, payload }),
    tick: () => invoke('job.tick', context, { lease: { jobId: 'tick', token: 'lease' } }),
    detail: async (runId: string) =>
      runsGetResult.parse(await provide('provide.runs.get', { runId })),
    resolve: (input: unknown) =>
      invoke(
        'provide.captures.resolve',
        {
          ...context,
          invocation: {
            kind: 'plugin',
            subject: 'quirky.project-resources',
            projectKeys: [projectKey]
          }
        },
        input
      ),
    restart: async () => {
      plugin.dispose?.()
      invoke = await start()
    }
  }
}

async function savePipeline(
  f: Awaited<ReturnType<typeof setup>>,
  id: string,
  name: string,
  build: string[] = []
) {
  await f.call('definitions_create', { id, starter: 'blank' })
  const saved = await f.act('definition.saveYaml', {
    id,
    expectedRevision: 1,
    rawYaml: [
      `id: ${id}`,
      `name: ${name}`,
      'stages:',
      '  - id: build',
      '    name: Build',
      '    prompt: Build it.',
      ...build,
      '    gate:',
      '      kind: evidence',
      '      check: tests-pass',
      '      command: pnpm test',
      '  - id: polish',
      '    name: Polish',
      '    prompt: Polish it.',
      '    gate:',
      '      kind: approval',
      ''
    ].join('\n')
  })
  expect(saved).toMatchObject({ issues: [], valid: true })
}

const reported = (micros: string) => ({ currency: 'USD', micros, quality: 'reported' })

it('keeps every attempt of a retried one-off, and what its agents cost, after it is archived', async () => {
  const f = await setup()
  await savePipeline(f, 'ship', 'Ship')
  const started = z.object({ run: z.object({ runId: z.string() }) }).parse(
    await f.call('one_off_start', {
      operationId: 'cart',
      workspaceId: `worktree:${worktreeId}`,
      pipelineId: 'ship',
      goal: 'Fix the cart total'
    })
  )
  const { runId } = started.run
  expect((await f.detail(runId)).run.cost).toEqual({
    currency: null,
    micros: null,
    quality: 'unavailable'
  })

  f.reports('sess-1', 'turn-1', 0.1, minutes(1))
  f.reports('unrelated-chat', 'turn-1', 9, minutes(2))
  await f.tick()
  f.reports('sess-1', 'turn-1', 0.25, minutes(3))
  f.reports('unrelated-chat', 'turn-1', 10, minutes(4))
  expect((await f.detail(runId)).run.cost).toEqual(reported('250000'))

  // Cargo and pytest name the failing test at the end of stdout, beside a long log on stderr.
  Object.assign(f.check, {
    exitCode: 1,
    stdout: `${'test cart::total ... ok\n'.repeat(80)}test cart::discount ... FAILED\n`,
    stderr: `${'   Compiling cart v0.1.0\n'.repeat(80)}FAIL cart.test.ts\nGITHUB_TOKEN=abc123def456`
  })
  await f.call('stage_advance', { runId, stageId: 'build' })
  f.chats.delete('unrelated-chat')
  // The resumed agent counts its cost from zero again.
  f.reports('sess-1', 'turn-2', 0.05, minutes(5))
  Object.assign(f.check, { exitCode: 0, stdout: '', stderr: '' })
  await f.call('stage_advance', { runId, stageId: 'build' })
  await f.tick()
  expect((await f.detail(runId)).run.cost).toEqual({
    currency: 'USD',
    micros: '300000',
    quality: 'partial'
  })

  f.reports('sess-2', 'turn-1', 0.4, minutes(11))
  await f.call('stage_advance', { runId, stageId: 'polish' })
  await f.call('runs_stop', { runId })
  await f.detail(runId)
  await f.restart()
  f.reports('sess-2', 'turn-1', 0.5, minutes(12))

  const detail = await f.detail(runId)
  expect(detail.run).toMatchObject({
    oneOff: true,
    status: 'stopped',
    archivedAt: expect.any(String),
    definition: { id: 'ship', revision: 2 },
    cost: reported('800000')
  })
  expect(detail.stages).toMatchObject([
    {
      stageId: 'build',
      attempts: 1,
      openedAt: expect.any(String),
      finishedAt: expect.any(String),
      gates: ['tests-pass:failed', 'tests-pass:verified'],
      checks: [
        { attempt: 1, outcome: 'failed', diagnostic: expect.stringContaining('FAIL cart.test.ts') },
        { attempt: 2, outcome: 'verified' }
      ],
      sessions: [{ sessionId: 'sess-1', agent: 'claude', model: 'sonnet' }],
      cost: reported('300000')
    },
    {
      stageId: 'polish',
      decisions: [{ kind: 'stage-approval', state: 'withdrawn' }],
      sessions: [{ sessionId: 'sess-2' }],
      cost: reported('500000')
    }
  ])
  expect(detail.stages[0]!.checks[0]!.diagnostic).toContain('cart::discount ... FAILED')
  expect(JSON.stringify(detail)).not.toContain('abc123def456')

  openPipelinesPanel((name, input) => f.command(name, input))
  const shown = (text: RegExp) =>
    [...document.querySelectorAll('button')].find((node) => text.test(node.textContent ?? ''))
  await vi.waitFor(() => expect(shown(/^Ship \(r2\)$/)).toBeTruthy())
  shown(/^Run History$/)!.click()
  shown(/^Ship · stopped · one-off · .* · USD 0\.8000 \(reported\)$/)!.click()
  const page = () => document.getElementById('view-root')!.textContent
  await vi.waitFor(() => expect(page()).toContain('Session sess-1'))
  expect(page()).toContain('Attempt 1 · claude / sonnet')
  expect(page()).toContain('FAIL cart.test.ts')
  expect(page()).toContain('stage approval · withdrawn')
})

it('replaces the agent after a failed check and says in the run what the new one was given', async () => {
  const f = await setup()
  await savePipeline(f, 'ship', 'Ship', [
    '    handoff:',
    '      policy: evidence-only',
    '      resources:',
    '        - provider: quirky.project-resources',
    '          id: inp_1',
    '          revision: r1',
    `          digest: ${'a'.repeat(64)}`,
    '          required: false',
    '    referee:',
    '      mode: advise'
  ])
  const { run } = z.object({ run: z.object({ runId: z.string() }) }).parse(
    await f.call('one_off_start', {
      operationId: 'cart',
      workspaceId: `worktree:${worktreeId}`,
      pipelineId: 'ship',
      goal: 'Fix the cart total'
    })
  )
  Object.assign(f.check, { exitCode: 1, stderr: 'FAIL cart.test.ts' })
  await f.call('stage_advance', { runId: run.runId, stageId: 'build' })
  await f.tick()
  await f.tick()
  expect((await f.detail(run.runId)).stages[0]?.sessions).toMatchObject([
    { sessionId: 'sess-1' },
    { sessionId: 'sess-2' }
  ])

  openPipelinesPanel((name, input) => f.command(name, input))
  const shown = (text: RegExp) =>
    [...document.querySelectorAll('button')].find((node) => text.test(node.textContent ?? ''))
  await vi.waitFor(() => expect(shown(/^Ship \(r2\)$/)).toBeTruthy())
  shown(/^Run History$/)!.click()
  shown(/^Ship · running/)!.click()
  const page = () => document.getElementById('view-root')!.textContent
  await vi.waitFor(() => expect(page()).toContain('Session sess-2'))
  expect(page()).toContain('Started with: Evidence only')
  expect(page()).toContain('Exact copy 1 was left out because it had expired.')
  expect(page()).toContain('It shared the workspace with earlier agents')
  expect(page()).toContain(
    'Attempt 1 · Advice: keep going (still exploring) · Not followed: low confidence'
  )
})

it('shows a check that ran again for a later stage, and the requirement its failure affects', async () => {
  const f = await setup()
  await savePipeline(f, 'ship', 'Ship', ['    required: true', '    recheck: {}'])
  const { items } = z
    .object({ items: z.array(z.object({ id: z.string(), digest: z.string() })) })
    .parse(await f.provide('provide.definitions.list', {}))
  const { reference } = z.object({ reference: z.object({ runId: z.string() }) }).parse(
    await f.provide('provide.v2.runs.start', {
      operationId: 'cart',
      workspace: `worktree:${worktreeId}`,
      brief: 'Fix the cart total',
      tracker: { namespace: 'issues', id: 'SHOP-1' },
      approval: { subject: 'owner', digest: '0'.repeat(64), expiresAt: Date.now() + 60_000 },
      definition: {
        id: 'ship',
        revision: 2,
        digest: items.find(({ id }) => id === 'ship')?.digest
      },
      requirements: {
        source: 'heimdall',
        id: 'cart',
        revision: 'r3',
        digest: '1'.repeat(64),
        snapshot: { id: 'snap-3', digest: null },
        criteria: [{ id: 'HEIM-REQ-1', stages: ['build'] }]
      }
    })
  )
  const { runId } = reference
  await f.call('stage_advance', { runId, stageId: 'build' })
  f.workspace.head = 'b'.repeat(40)
  Object.assign(f.check, { exitCode: 1, stderr: 'FAIL cart.test.ts' })
  expect(await f.call('stage_advance', { runId, stageId: 'polish' })).toMatchObject({
    outcome: 'failed',
    message: expect.stringContaining('This affects HEIM-REQ-1.')
  })

  const listed = runsRechecksResult.parse(await f.provide('provide.runs.rechecks', { runId }))
  expect(listed).toMatchObject({ enabled: true, cursor: null })
  expect(listed.records.map(({ record }) => record)).toEqual(['recheck', 'requirement', 'finding'])
  expect(await f.call('runs_rechecks', { runId })).toEqual(listed)
  const evidence = runsEvidenceResult.parse(
    await f.provide('provide.v2.runs.evidence', { runId, record: 'check' })
  )
  expect(evidence.records.map(({ key }) => key)).toContain(
    listed.records.flatMap((record) => (record.record === 'recheck' ? [record.checkKey] : []))[0]
  )
  rechecksReportResult.parse(await f.provide('provide.rechecks.report', {}))

  openPipelinesPanel((name, input) => f.command(name, input))
  const shown = (text: RegExp) =>
    [...document.querySelectorAll('button')].find((node) => text.test(node.textContent ?? ''))
  await vi.waitFor(() => expect(shown(/^Ship \(r2\)$/)).toBeTruthy())
  shown(/^Run History$/)!.click()
  shown(/^Ship · running/)!.click()
  const page = () => document.getElementById('view-root')!.textContent
  await vi.waitFor(() => expect(page()).toContain('HEIM-REQ-1 · not met'))
  expect(page()).toContain('Build · passed · its check fails now')
  expect(page()).toContain('aaaaaaaa → bbbbbbbb · failed · Why: input changed')
  expect(page()).toContain('Checked again for Polish')
})

it('offers a run and what its finished stages wrote for saving, and opens them again', async () => {
  const f = await setup()
  await savePipeline(f, 'ship', 'Ship', [
    '    outputs:',
    '      - key: notes',
    '        path: docs/notes.md'
  ])
  const { run } = z.object({ run: z.object({ runId: z.string() }) }).parse(
    await f.call('one_off_start', {
      operationId: 'cart',
      workspaceId: `worktree:${worktreeId}`,
      pipelineId: 'ship',
      goal: 'Fix the cart total'
    })
  )
  const output = `${run.runId}/build/notes`
  const resolve = (type: string, id: string) => f.resolve({ type, id })
  expect(await resolve('output', output)).toEqual({ state: 'missing' })
  await f.call('stage_advance', { runId: run.runId, stageId: 'build' })

  const offered: { projectKey: string; title: string; record: object }[] = []
  const { navigate } = openPipelinesPanel((name, input) => f.command(name, input), {
    title: 'Save to Library',
    offer: async (offer) => {
      offered.push(offer)
      return true
    }
  })
  await vi.waitFor(() =>
    expect(document.getElementById('view-root')!.textContent).toContain('Ship')
  )
  await navigate({
    slotId: 'workspace-run-pipeline',
    projectKey,
    resourceId: `output:${output}`
  })
  const buttons = [...document.querySelectorAll('button')].filter(
    (node) => node.textContent === 'Save to Library'
  )
  expect(offered).toEqual([])
  for (const node of buttons) {
    node.click()
  }
  expect(offered).toEqual([
    { projectKey, title: 'Ship', record: { type: 'run', id: run.runId } },
    { projectKey, title: 'docs/notes.md', record: { type: 'output', id: output } }
  ])
  expect(await resolve('run', run.runId)).toMatchObject({
    state: 'found',
    title: `Ship · ${run.runId}`
  })
  expect(await resolve('output', output)).toMatchObject({
    state: 'found',
    title: 'docs/notes.md · Ship'
  })
  expect(await resolve('run', 'run_other')).toEqual({ state: 'missing' })
})

it('keeps the stopped run when its workstream switches pipeline, and never shows its unknown cost as zero', async () => {
  const f = await setup()
  await savePipeline(f, 'ship', 'Ship')
  await savePipeline(f, 'patch', 'Patch')
  const created = await f.lifecycle.create({
    operationId: 'create',
    projectKey,
    name: 'Cart',
    goal: 'Fix the cart total',
    launchOrchestrator: false,
    attachedWorkspaces: [
      { workspaceId: worktreeId, hostId: 'local', label: 'web', isFolder: false, repoId: 'web' }
    ]
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const scopeId = created.workstream.id
  const run = z.object({ runId: z.string() })
  const first = run.parse(
    await f.call('runs_apply', { scopeId, pipelineId: 'ship', operationId: 'apply' })
  )
  Object.assign(f.check, { exitCode: 1, stderr: 'FAIL cart.test.ts' })
  await f.call('stage_advance', { runId: first.runId, stageId: 'build' })
  const second = run.parse(
    await f.act('run.switch', { scopeId, pipelineId: 'patch', operationId: 'switch' })
  )
  await f.restart()

  const unknown = { currency: null, micros: null, quality: 'unavailable' }
  expect(await f.detail(first.runId)).toMatchObject({
    run: { status: 'stopped', definition: { id: 'ship', revision: 2 }, cost: unknown },
    stages: [{ attempts: 1, checks: [{ outcome: 'failed' }], cost: unknown }, {}]
  })
  expect(await f.detail(second.runId)).toMatchObject({
    run: { status: 'running', definition: { id: 'patch', revision: 2 }, currentStageId: 'build' },
    stages: [{ attempts: 0, checks: [] }, {}]
  })
  const listed = z
    .object({ runs: z.array(run) })
    .parse(await f.call('runs_list', { scopeId }))
    .runs.map((item) => item.runId)
  expect(new Set(listed)).toEqual(new Set([first.runId, second.runId]))
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADAPTIVE_LOOP_CHANNELS } from '../../../../../shared/fork-loops/adaptive-loop-api'
import { completeObjective } from '../../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { LOOPS_CHANNELS } from '../../../../../shared/fork-loops/api'
import { LOOP_CHECKPOINT_CHANNELS } from '../../../../../shared/fork-loops/loop-checkpoint-api'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../../../../shared/fork-loops/capability'
import type {
  CheckOutcome,
  LoopConfig,
  LoopSnapshot
} from '../../../../../shared/fork-loops/loop-types'
import { RUNTIME_CAPABILITIES } from '../../../../../shared/protocol-version'
import { LoopDatabase } from '../../../../fork-loops/loop-database'
import { LoopHandoffRecords } from '../../../../fork-loops/loop-handoff-records'
import { LoopService } from '../../../../fork-loops/loop-service'
import { LoopStartDrafts } from '../../../../fork-loops/loop-start-drafts'
import { LoopStore } from '../../../../fork-loops/loop-store'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { mapRuntimeError } from '../../errors'
import { ALL_RPC_METHODS } from '../index'
import { ADAPTIVE_LOOPS_METHODS } from './adaptive-loops'
import { LOOP_CHECKPOINT_METHODS } from './loop-checkpoints'
import { LOOPS_METHODS } from './loops'
import { bindLoopService, bindLoopStartDrafts } from './service-binding'

const CONFIG: LoopConfig = {
  promptSource: { kind: 'repeat', body: 'fix the failing tests' },
  pacing: { kind: 'on-idle' },
  sessionPolicy: 'continue',
  done: {},
  caps: {},
  noProgress: false,
  checkpointCommits: false,
  askBeforeNext: false,
  resumeAtLimitReset: false
}

const CHECK: CheckOutcome = {
  ran: true,
  pass: true,
  exitCode: 0,
  timedOut: false,
  stdoutTail: 'check out',
  stderrTail: 'check err',
  durationMs: 1
}

const CREATE_PARAMS = {
  worktreeId: 'wt-1',
  name: 'Fix tests',
  agent: 'claude',
  preset: 'queue',
  config: { ...CONFIG, promptSource: { kind: 'queue', repeatQueue: false } },
  queueItems: ['first', 'second']
}

const ADAPTIVE = {
  version: 1,
  evidenceScope: 'queue-item',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'tests',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
      }
    ]
  }
}

const VALID_PARAMS: Record<string, Record<string, unknown>> = {
  [LOOPS_CHANNELS.create]: CREATE_PARAMS,
  [LOOPS_CHANNELS.list]: {},
  [LOOPS_CHANNELS.get]: { loopId: 'loop-seed' },
  [LOOPS_CHANNELS.pause]: { loopId: 'loop-seed', mode: 'after-iteration' },
  [LOOPS_CHANNELS.resume]: { loopId: 'loop-seed' },
  [LOOPS_CHANNELS.stop]: { loopId: 'loop-seed', mode: 'now' },
  [LOOPS_CHANNELS.steer]: { loopId: 'loop-seed', text: 'look at the parser' },
  [LOOPS_CHANNELS.edit]: { loopId: 'loop-seed', patch: { name: 'Renamed' } },
  [LOOPS_CHANNELS.queue]: { loopId: 'loop-seed', op: { op: 'add', body: 'next' } },
  [LOOPS_CHANNELS.bindTab]: { loopId: 'loop-seed', tabId: 'tab-0', paneKey: 'tab-0:leaf-0' },
  [LOOPS_CHANNELS.detach]: { loopId: 'loop-seed' },
  [LOOPS_CHANNELS.openTab]: { loopId: 'loop-seed' },
  [LOOPS_CHANNELS.iterations]: { loopId: 'loop-seed' }
}

const databases: LoopDatabase[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function createHarness() {
  const database = new LoopDatabase(':memory:')
  databases.push(database)
  const store = new LoopStore(database)
  const service = new LoopService({
    store,
    runtime: {},
    driverDeps: {
      handoffs: { records: new LoopHandoffRecords(database) },
      observer: { observeIteration: vi.fn() },
      inputAttribution: { noteLoopWrite: vi.fn(), userIdleFor: () => true },
      tools: {
        snapshotTree: vi.fn(async () => null),
        diffTrees: vi.fn(async () => ({ added: 0, removed: 0, files: [] })),
        runCheck: vi.fn(async () => CHECK),
        evaluate: vi.fn(async () => ({ verdict: 'met' as const, reason: 'ok' })),
        readUsage: vi.fn(async () => null),
        readUsageLimit: vi.fn(() => null)
      },
      targets: vi.fn(async () => {
        throw new Error('targets are not used by these tests')
      })
    },
    notify: vi.fn()
  })
  const runtime = new QuirkyRuntimeService()
  bindLoopService(runtime, service)
  store.insertLoop({
    id: 'loop-seed',
    worktreeId: 'wt-1',
    workspaceKind: 'git',
    executionHostId: 'local',
    name: 'Seed',
    slug: 'seed-1',
    agent: 'claude',
    preset: 'until-done',
    config: CONFIG,
    state: 'paused',
    pauseReason: 'user',
    tabId: 'tab-0',
    paneKey: 'tab-0:leaf-0',
    ptyId: 'pty-0'
  })
  return { service, store, ctx: { runtime } satisfies RpcContext }
}

function findMethod(name: string) {
  const method = eraseRpcMethods(LOOPS_METHODS).find((candidate) => candidate.name === name)
  if (!method?.params) {
    throw new Error(`Method not found: ${name}`)
  }
  return { handler: method.handler, params: method.params }
}

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = findMethod(name)
  return method.handler(method.params.parse(params), ctx)
}

function snapshotOf(overrides: Partial<LoopSnapshot> = {}): LoopSnapshot {
  return {
    id: 'loop-1',
    worktreeId: 'wt-1',
    name: 'Fix tests',
    agent: 'claude',
    preset: 'until-done',
    config: CONFIG,
    state: 'running',
    iterationsCompleted: 0,
    detached: false,
    skippedTicks: 0,
    activeMs: 0,
    queue: [],
    recentIterations: [],
    ...overrides
  }
}

const UNNAMED_CALLER = { kind: 'unknown', paneKey: null, terminalHandle: null }

describe('loops RPC registration', () => {
  it('registers every loops method as a workspace method', () => {
    const names = Object.values(LOOPS_CHANNELS)

    expect(LOOPS_METHODS.map((method) => method.name).sort()).toEqual([...names].sort())
    expect(LOOPS_METHODS.every((method) => method.permission === 'workspace')).toBe(true)
  })

  it('is part of the host method registry', () => {
    const registered = new Set(ALL_RPC_METHODS.map((method) => method.name))

    for (const name of Object.values(LOOPS_CHANNELS)) {
      expect(registered.has(name)).toBe(true)
    }
  })

  it('advertises the loops capabilities', () => {
    expect(RUNTIME_CAPABILITIES).toContain(LOOPS_RUNTIME_CAPABILITY)
    expect(LOOPS_RUNTIME_CAPABILITY).toBe('loops.v1')
    expect(RUNTIME_CAPABILITIES).toContain(LOOPS_ADAPTIVE_RUNTIME_CAPABILITY)
    expect(LOOPS_ADAPTIVE_RUNTIME_CAPABILITY).toBe('loops.adaptive.v1')
    expect(RUNTIME_CAPABILITIES).toContain(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY)
    expect(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY).toBe('loops.checkpoints.v1')
    expect(RUNTIME_CAPABILITIES).toContain(LOOPS_HANDOFF_RUNTIME_CAPABILITY)
    expect(LOOPS_HANDOFF_RUNTIME_CAPABILITY).toBe('loops.handoff.v1')
    expect(RUNTIME_CAPABILITIES).toContain(LOOPS_REFEREE_RUNTIME_CAPABILITY)
    expect(LOOPS_REFEREE_RUNTIME_CAPABILITY).toBe('loops.referee.v1')
    expect(RUNTIME_CAPABILITIES).toContain(LOOPS_TRADEOFFS_RUNTIME_CAPABILITY)
    expect(LOOPS_TRADEOFFS_RUNTIME_CAPABILITY).toBe('loops.tradeoffs.v1')
  })
})

describe('loops.create with a draft', () => {
  it('starts it once for this computer, and never for a paired one or as an ordinary loop', async () => {
    const { service, ctx } = createHarness()
    const ordinary = vi.spyOn(service, 'create')
    const params = { ...CREATE_PARAMS, operationId: 'draft-1' }
    await expect(call(LOOPS_CHANNELS.create, params, ctx)).rejects.toMatchObject({
      code: 'loop_runtime_unavailable'
    })

    const directory = mkdtempSync(join(tmpdir(), 'loops-rpc-'))
    try {
      const create = vi.fn(async () => snapshotOf())
      const drafts = new LoopStartDrafts({
        profileDirectory: () => directory,
        create,
        findLoop: () => null,
        isAllowed: async () => true,
        isUnchanged: async () => true,
        newId: () => 'draft-1'
      })
      bindLoopStartDrafts(ctx.runtime, drafts)
      const { worktreeId, name } = CREATE_PARAMS
      const operation = { pluginKey: 'quirky.probe', projectKey: 'project:a', operationId: 'op-1' }
      await drafts.open({ ...operation, worktreeId, name, prompt: 'go' }, () => true)

      await expect(
        call(LOOPS_CHANNELS.create, params, { ...ctx, pairedDeviceId: 'phone' })
      ).rejects.toMatchObject({ code: 'loop_changed' })
      expect(create).not.toHaveBeenCalled()

      expect(await call(LOOPS_CHANNELS.create, params, ctx)).toEqual(snapshotOf())
      expect(create).toHaveBeenCalledExactlyOnceWith(CREATE_PARAMS, expect.anything())
      expect(ordinary).not.toHaveBeenCalled()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('loop checkpoint RPC', () => {
  const params = {
    [LOOP_CHECKPOINT_CHANNELS.list]: { loopId: 'loop-seed' },
    [LOOP_CHECKPOINT_CHANNELS.choose]: { loopId: 'loop-seed', checkpoint: 1 },
    [LOOP_CHECKPOINT_CHANNELS.preview]: { loopId: 'loop-seed', checkpoint: 1 },
    [LOOP_CHECKPOINT_CHANNELS.apply]: {
      loopId: 'loop-seed',
      checkpoint: 1,
      token: 'abc',
      paths: ['src/app.ts']
    },
    [LOOP_CHECKPOINT_CHANNELS.export]: { loopId: 'loop-seed', checkpoint: 1 },
    [LOOP_CHECKPOINT_CHANNELS.keepCurrent]: { loopId: 'loop-seed' },
    [LOOP_CHECKPOINT_CHANNELS.recordEffect]: { loopId: 'loop-seed', description: 'deployed' }
  }

  it.each(Object.entries(params))(
    'serves %s to workspace clients and says so when the host keeps none',
    async (name, valid) => {
      expect(ALL_RPC_METHODS.map((registered) => registered.name)).toContain(name)
      const method = eraseRpcMethods(LOOP_CHECKPOINT_METHODS).find(
        (candidate) => candidate.name === name
      )
      expect(method?.permission).toBe('workspace')
      expect(method?.params?.safeParse({ ...valid, force: true }).success).toBe(false)
      const { ctx } = createHarness()
      await expect(
        (async () => method?.handler(method.params?.parse(valid), ctx))()
      ).rejects.toMatchObject({ code: 'loop_checkpoint_unavailable' })
    }
  )
})

describe('loops RPC params', () => {
  it('accepts the params the preload and CLI send', () => {
    for (const [name, params] of Object.entries(VALID_PARAMS)) {
      expect(findMethod(name).params.safeParse(params).success, name).toBe(true)
    }
    expect(findMethod(LOOPS_CHANNELS.list).params.safeParse({ worktreeId: 'wt-1' }).success).toBe(
      true
    )
    expect(
      findMethod(LOOPS_CHANNELS.resume).params.safeParse({ loopId: 'a', addIterations: 5 }).success
    ).toBe(true)
    expect(
      findMethod(LOOPS_CHANNELS.iterations).params.safeParse({ loopId: 'a', limit: 20 }).success
    ).toBe(true)
  })

  it('takes an objective on create and edit, but not beside a done check', () => {
    const create = findMethod(LOOPS_CHANNELS.create).params
    const params = { ...CREATE_PARAMS, config: { ...CREATE_PARAMS.config, adaptive: ADAPTIVE } }
    expect(create.parse(params)).toEqual(params)
    const done = { evaluator: { condition: 'tests are green' } }
    expect(create.safeParse({ ...params, config: { ...params.config, done } }).success).toBe(false)
    const edit = findMethod(LOOPS_CHANNELS.edit).params
    for (const patch of [{ adaptive: ADAPTIVE }, { adaptive: null }]) {
      expect(edit.parse({ loopId: 'a', patch })).toEqual({ loopId: 'a', patch })
    }
  })

  it.each<[string, Record<string, unknown>]>([
    [LOOPS_CHANNELS.create, { ...CREATE_PARAMS, agent: 'not-an-agent' }],
    [LOOPS_CHANNELS.create, { ...CREATE_PARAMS, queueItems: [''] }],
    [LOOPS_CHANNELS.list, { worktreeId: '' }],
    [LOOPS_CHANNELS.get, {}],
    [LOOPS_CHANNELS.get, { loopId: '' }],
    [LOOPS_CHANNELS.pause, { loopId: 'a', mode: 'now' }],
    [LOOPS_CHANNELS.resume, { loopId: 'a', addIterations: 0 }],
    [LOOPS_CHANNELS.stop, { loopId: 'a', mode: 'later' }],
    [LOOPS_CHANNELS.steer, { loopId: 'a', text: '' }],
    [LOOPS_CHANNELS.edit, { loopId: 'a', patch: { unknown: true } }],
    [LOOPS_CHANNELS.queue, { loopId: 'a', op: { op: 'rotate' } }],
    [LOOPS_CHANNELS.bindTab, { loopId: 'a', tabId: 'tab-0' }],
    [LOOPS_CHANNELS.detach, { loopId: 'a', extra: 1 }],
    [LOOPS_CHANNELS.openTab, { loopId: 3 }],
    [LOOPS_CHANNELS.iterations, { loopId: 'a', limit: 0 }]
  ])('rejects invalid params for %s', (name, params) => {
    expect(findMethod(name).params.safeParse(params).success).toBe(false)
  })
})

describe('loops RPC handlers', () => {
  it('reports an unbound runtime as loop_runtime_unavailable for every method', async () => {
    const ctx: RpcContext = { runtime: new QuirkyRuntimeService() }

    for (const [name, params] of Object.entries(VALID_PARAMS)) {
      await expect(call(name, params, ctx), name).rejects.toMatchObject({
        code: 'loop_runtime_unavailable'
      })
    }
  })

  it.each([
    [ADAPTIVE_LOOP_CHANNELS.budget, { loopId: 'loop-seed' }],
    [ADAPTIVE_LOOP_CHANNELS.acceptUnmeasured, { loopId: 'loop-seed', operationId: 'op-1' }],
    [ADAPTIVE_LOOP_CHANNELS.attempts, { loopId: 'loop-seed' }],
    [
      ADAPTIVE_LOOP_CHANNELS.decide,
      { loopId: 'loop-seed', decisionId: 'decision-1', answer: 'approve' }
    ],
    [
      ADAPTIVE_LOOP_CHANNELS.draftObjective,
      { worktreeId: 'wt-1', agent: 'claude', prompt: 'fix the tests' }
    ]
  ])(
    'answers %s with loop_runtime_unavailable on a host that has not bound it',
    async (name, params) => {
      const method = eraseRpcMethods(ADAPTIVE_LOOPS_METHODS).find((entry) => entry.name === name)
      const run = async () => method?.handler(method.params?.parse(params), createHarness().ctx)
      await expect(run()).rejects.toMatchObject({ code: 'loop_runtime_unavailable' })
    }
  )

  it('creates a loop from the full input, queue items included', async () => {
    const { service, ctx } = createHarness()
    const created = snapshotOf({ preset: 'queue' })
    const create = vi.spyOn(service, 'create').mockResolvedValue(created)

    const result = await call(LOOPS_CHANNELS.create, CREATE_PARAMS, ctx)

    expect(result).toBe(created)
    expect(create).toHaveBeenCalledWith(CREATE_PARAMS)
  })

  it.each<[string, Partial<RpcContext>, string, string | null]>([
    [
      'refuses full access from a paired device',
      { caller: { kind: 'paired-device', deviceId: 'd-1' } },
      'full-access',
      'Paired clients cannot launch an agent with Full access.'
    ],
    [
      'refuses full access from a remote client that names no caller',
      { clientKind: 'mobile' },
      'full-access',
      'Paired clients cannot launch an agent with Full access.'
    ],
    [
      'lets a paired device choose less',
      { caller: { kind: 'paired-device', deviceId: 'd-1' } },
      'plan',
      null
    ],
    ['lets this Mac choose full access', { caller: { kind: 'desktop' } }, 'full-access', null],
    [
      'refuses an unknown permission mode',
      { caller: { kind: 'desktop' } },
      'root',
      'Unknown launch permission mode.'
    ]
  ])('%s on create', async (_rule, caller, mode, refusal) => {
    const { service, ctx } = createHarness()
    const create = vi.spyOn(service, 'create').mockResolvedValue(snapshotOf())
    const params = {
      ...CREATE_PARAMS,
      launchOverrides: { model: 'opus', optionValues: { permissionMode: mode } }
    }
    const created = call(LOOPS_CHANNELS.create, params, { ...ctx, ...caller })
    await (refusal ? expect(created).rejects.toThrow(refusal) : created)
    expect(create).toHaveBeenCalledTimes(refusal ? 0 : 1)
  })

  it('refuses full access from a paired device for a loop with handoffs and a referee', async () => {
    const { service, ctx } = createHarness()
    const create = vi.spyOn(service, 'create')
    const params = {
      ...CREATE_PARAMS,
      config: {
        ...CREATE_PARAMS.config,
        adaptive: ADAPTIVE,
        handoff: { version: 1, policy: 'adaptive' },
        referee: { version: 1, mode: 'act' }
      },
      launchOverrides: { optionValues: { permissionMode: 'full-access' } }
    }
    expect(findMethod(LOOPS_CHANNELS.create).params.safeParse(params).success).toBe(true)
    await expect(
      call(LOOPS_CHANNELS.create, params, {
        ...ctx,
        caller: { kind: 'paired-device', deviceId: 'd-1' }
      })
    ).rejects.toThrow('Paired clients cannot launch an agent with Full access.')
    expect(create).not.toHaveBeenCalled()
  })

  it('holds every agent in the pool to the same rule, on create and on edit', async () => {
    const { service, ctx } = createHarness()
    const create = vi.spyOn(service, 'create').mockResolvedValue(snapshotOf())
    const edit = vi.spyOn(service, 'edit').mockResolvedValue(snapshotOf())
    const paired: RpcContext = { ...ctx, caller: { kind: 'paired-device', deviceId: 'd-1' } }
    const agents = (permissionMode: string) => ({
      version: 1,
      exploration: 'other-agents',
      pool: [
        { id: 'a', agent: 'claude', permissionMode: 'plan' },
        { id: 'b', agent: 'codex', permissionMode }
      ],
      maxChanges: 4
    })
    const createWith = (mode: string) =>
      call(
        LOOPS_CHANNELS.create,
        {
          ...CREATE_PARAMS,
          preset: 'until-done',
          queueItems: undefined,
          config: {
            ...CONFIG,
            done: {},
            adaptive: { version: 1, evidenceScope: 'loop', objective: completeObjective },
            agents: agents(mode)
          }
        },
        paired
      )
    const editWith = (mode: string) =>
      call(LOOPS_CHANNELS.edit, { loopId: 'loop-1', patch: { agents: agents(mode) } }, paired)
    await expect(createWith('full-access')).rejects.toThrow('Full access')
    await expect(editWith('full-access')).rejects.toThrow('Full access')
    expect([create, edit].map((method) => method.mock.calls.length)).toEqual([0, 0])
    await createWith('ask')
    await editWith('ask')
    expect([create, edit].map((method) => method.mock.calls.length)).toEqual([1, 1])
  })

  it('offers no way to change the agent or its launch settings on edit', () => {
    const edit = findMethod(LOOPS_CHANNELS.edit).params
    const launchOverrides = { optionValues: { permissionMode: 'full-access' } }
    expect(edit.safeParse({ loopId: 'a', patch: { launchOverrides } }).success).toBe(false)
    expect(edit.safeParse({ loopId: 'a', patch: { agent: 'codex' } }).success).toBe(false)
  })

  it('lists and gets snapshots', async () => {
    const { ctx } = createHarness()

    expect(await call(LOOPS_CHANNELS.list, {}, ctx)).toMatchObject([{ id: 'loop-seed' }])
    expect(await call(LOOPS_CHANNELS.list, { worktreeId: 'other' }, ctx)).toEqual([])
    expect(await call(LOOPS_CHANNELS.get, { loopId: 'loop-seed' }, ctx)).toMatchObject({
      id: 'loop-seed',
      state: 'paused'
    })
  })

  it('keeps the loop error code for an unknown loop', async () => {
    const { ctx } = createHarness()

    await expect(call(LOOPS_CHANNELS.get, { loopId: 'missing' }, ctx)).rejects.toMatchObject({
      code: 'loop_not_found'
    })
    await expect(call(LOOPS_CHANNELS.iterations, { loopId: 'missing' }, ctx)).rejects.toMatchObject(
      { code: 'loop_not_found' }
    )
  })

  it('maps a thrown loop error to its own code over the wire', async () => {
    const { ctx } = createHarness()
    const error = await call(LOOPS_CHANNELS.get, { loopId: 'missing' }, ctx).catch(
      (thrown: unknown) => thrown
    )

    const failure = mapRuntimeError('req-1', { runtimeId: 'rt-1' }, error)

    expect(failure.error.code).toBe('loop_not_found')
  })

  it('keeps the loop error code for an invalid transition', async () => {
    const { ctx } = createHarness()
    await call(LOOPS_CHANNELS.stop, { loopId: 'loop-seed', mode: 'now' }, ctx)

    await expect(
      call(LOOPS_CHANNELS.steer, { loopId: 'loop-seed', text: 'too late' }, ctx)
    ).rejects.toMatchObject({ code: 'loop_invalid_transition' })
  })

  it('delegates each mutation to the service with the parsed arguments', async () => {
    const { service, ctx } = createHarness()
    const result = snapshotOf()
    const spies = {
      pause: vi.spyOn(service, 'pause').mockResolvedValue(result),
      resume: vi.spyOn(service, 'resume').mockResolvedValue(result),
      stop: vi.spyOn(service, 'stop').mockResolvedValue(result),
      steer: vi.spyOn(service, 'steer').mockResolvedValue(result),
      edit: vi.spyOn(service, 'edit').mockResolvedValue(result),
      queue: vi.spyOn(service, 'queue').mockResolvedValue(result),
      bindTab: vi.spyOn(service, 'bindTab').mockResolvedValue(result),
      detach: vi.spyOn(service, 'detach').mockResolvedValue(result),
      openTab: vi.spyOn(service, 'openTab').mockResolvedValue(result)
    }

    await call(LOOPS_CHANNELS.pause, { loopId: 'a', mode: 'after-iteration' }, ctx)
    await call(LOOPS_CHANNELS.resume, { loopId: 'a', addIterations: 4 }, ctx)
    await call(LOOPS_CHANNELS.resume, { loopId: 'b' }, ctx)
    await call(LOOPS_CHANNELS.stop, { loopId: 'a', mode: 'now' }, ctx)
    await call(LOOPS_CHANNELS.stop, { loopId: 'b', mode: 'now', expectedRevision: 3 }, ctx)
    await call(LOOPS_CHANNELS.steer, { loopId: 'a', text: 'hello' }, ctx)
    await call(LOOPS_CHANNELS.edit, { loopId: 'a', patch: { name: 'New' } }, ctx)
    await call(LOOPS_CHANNELS.queue, { loopId: 'a', op: { op: 'remove', id: 'q1' } }, ctx)
    await call(LOOPS_CHANNELS.bindTab, { loopId: 'a', tabId: 't', paneKey: 't:l' }, ctx)
    await call(LOOPS_CHANNELS.detach, { loopId: 'a' }, ctx)
    await call(LOOPS_CHANNELS.openTab, { loopId: 'a' }, ctx)

    expect(spies.pause).toHaveBeenCalledWith('a', 'after-iteration')
    expect(spies.resume.mock.calls).toEqual([
      ['a', { addIterations: 4 }, UNNAMED_CALLER],
      ['b', {}, UNNAMED_CALLER]
    ])
    expect(spies.stop.mock.calls).toEqual([
      ['a', 'now'],
      ['b', 'now', { expectedRevision: 3 }]
    ])
    expect(spies.steer).toHaveBeenCalledWith('a', 'hello')
    expect(spies.edit).toHaveBeenCalledWith('a', { name: 'New' }, {}, UNNAMED_CALLER)
    expect(spies.queue).toHaveBeenCalledWith('a', { op: 'remove', id: 'q1' }, UNNAMED_CALLER)
    expect(spies.bindTab).toHaveBeenCalledWith('a', { tabId: 't', paneKey: 't:l' })
    expect(spies.detach).toHaveBeenCalledWith('a')
    expect(spies.openTab).toHaveBeenCalledWith('a')
  })

  it('returns finished iterations with evidence tails, newest last', async () => {
    const { store, ctx } = createHarness()
    for (const n of [1, 2, 3]) {
      store.insertIteration('loop-seed', {
        n,
        attempt: 0,
        promptSent: `prompt ${n}`,
        startedAt: n * 1000,
        endedAt: n * 1000 + 500,
        endReason: 'settled',
        check: CHECK,
        outputTail: `agent out ${n}`
      })
    }

    const all = await call(LOOPS_CHANNELS.iterations, { loopId: 'loop-seed' }, ctx)
    const limited = await call(LOOPS_CHANNELS.iterations, { loopId: 'loop-seed', limit: 2 }, ctx)

    expect(all).toMatchObject([{ n: 1 }, { n: 2 }, { n: 3, outputTail: 'agent out 3' }])
    expect(all).toMatchObject([
      {},
      {},
      { check: { stdoutTail: 'check out', stderrTail: 'check err' } }
    ])
    expect(limited).toMatchObject([{ n: 2 }, { n: 3 }])
  })
})

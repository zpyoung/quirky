import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../shared/agent-session-turn-record'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { CheckCorrections } from '../native-chat/check-plan/check-corrections'
import {
  CHAT,
  openCheckPlanChat,
  removeCheckPlanChats
} from '../native-chat/check-plan/check-plan-chat-test-support'
import { PluginExecutionLeaseRegistry } from '../plugins/plugin-execution-leases'
import { launchFinderOf } from '../plugins/plugin-session-launches'
import type { PluginSessionRuntime } from '../plugins/plugin-session-runtime'
import { dispatchScopedSessionOperation } from '../plugins/plugin-sessions'
import { sessionsOwner } from '../plugins/plugin-sessions-owner'
import { operationKey } from '../plugins/plugin-operation-file'
import { catalog, plugin, WORKTREE } from '../plugins/plugin-chat-test-rig'
import { raceSpending } from './loop-budget-accounting'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import { adaptiveLoop } from './loop-budget.test-support'
import type { LoopCaller } from './loop-caller'
import { LoopDatabase } from './loop-database'
import { closeHarnessDatabases, FAIL, PASS } from './loop-driver.test-support'
import { recordOf } from './loop-history.test-support'
import type { FoundStart } from './loop-nested-agents'
import {
  chatAt,
  createNestedHarness,
  DESKTOP,
  LOOP_AGENT,
  nestedHarnessWith,
  ScriptedAgents
} from './loop-nested-work.test-support'
import type { LoopWorkCause, NestedOrigin } from './loop-nested-start'
import type { NestedSeen } from './loop-nested-work-store'
import { LoopStore } from './loop-store'

const LIMITED = adaptiveLoop({ caps: { maxCostUsd: 10 } })
const PROJECT = 'project:a'
const LEASE = 'lease-1'
const PLUGIN_KEY = plugin().pluginKey
const NO_LOOP: LoopWorkCause = { payer: null, isPerson: false, problem: null }
const folders: string[] = []

afterEach(async () => {
  closeHarnessDatabases()
  await closeProviderTimelineRigs()
  removeCheckPlanChats()
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }))
})

/** Plugins that start agents through the real sessions owner. Its launches name `sessionIds`. */
function pluginHost(directory: string, sessionIds: string[]) {
  const launched: string[] = []
  const host: PluginSessionRuntime = {
    call: vi.fn<PluginSessionRuntime['call']>(async (method) => {
      const sessionId = sessionIds.shift()
      if (method !== 'agent.launchReplay' || !sessionId) {
        return { ok: false, code: 'unexpected', message: method }
      }
      launched.push(sessionId)
      return {
        ok: true,
        result: {
          outcome: { kind: 'structured', sessionId, handle: `handle-${sessionId}` },
          worktreeId: WORKTREE,
          receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: '.' }
        }
      }
    }),
    chats: async () => [],
    unservedReason: async () => null,
    paneHandle: () => null,
    isAsleep: () => false,
    renameChat: async () => {},
    stopChat: async () => {},
    launchOutcome: async () => ({ status: 'unknown' })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner reads only these store members on the paths under test.
  const store = {
    getSettings: () => ({ disabledTuiAgents: [] }),
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({})
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the injected host replaces every runtime use.
  const runtime = {} as never
  const owner = sessionsOwner(store, runtime, directory, host)
  const leases = new PluginExecutionLeaseRegistry()
  const consumer = plugin()
  leases.acquire(consumer.pluginKey, 'gen-1', {
    projectKey: PROJECT,
    leaseId: LEASE,
    operationId: 'lease-op',
    allowedWorkspaceIds: [WORKTREE],
    maxConcurrentWorkers: 5,
    ttlMs: 60_000,
    allowExpansion: false
  })
  return {
    launched,
    releaseLease: () => leases.release(consumer.pluginKey, { projectKey: PROJECT, leaseId: LEASE }),
    find: async (origin: NestedOrigin): Promise<FoundStart> => {
      const found =
        origin.kind === 'plugin'
          ? await launchFinderOf(runtime)?.(
              operationKey(origin.pluginKey, origin.projectKey, origin.operationId)
            )
          : undefined
      const session = found?.launch?.session
      return session ? { address: chatAt(session.sessionId) } : 'unknown'
    },
    launch: (
      operationId: string,
      work: ReturnType<typeof createNestedHarness>['work'],
      { leaseId, cause }: { leaseId?: string; cause?: LoopWorkCause }
    ) =>
      dispatchScopedSessionOperation(
        consumer,
        'sessions.launch',
        {
          operationId,
          projectKey: PROJECT,
          workspaceId: WORKTREE,
          agent: leaseId ? 'codex' : 'claude',
          prompt: 'Go on',
          ...(leaseId ? { leaseId } : {})
        },
        catalog,
        owner,
        leases,
        () => {},
        undefined,
        undefined,
        undefined,
        { host: work, cause }
      )
  }
}

/** A chat whose unit test fails for the request it works on. */
async function failingChat(
  spending: ConstructorParameters<typeof CheckCorrections>[0]['spending']
) {
  const chat = openCheckPlanChat('folder')
  const { journal } = await openProviderTimelineRig()
  await chat.begin()
  await journal.appendItem(
    { provider: 'quirky', clientMessageId: 'turn-1' },
    agentJournalTurnBody({
      turnId: 'turn-1',
      state: 'running',
      userItemId: agentJournalSubmissionKey('message-1'),
      startedAt: chat.world.now
    }),
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const corrections = new CheckCorrections({
    records: chat.records,
    judge: (sessionId) => chat.service.judge(sessionId),
    directory: async () => chat.directory,
    journal: () => journal,
    spending,
    now: () => chat.world.now,
    limits: { perRequest: 2 }
  })
  return {
    fail: async (content: string) => {
      chat.write('src/retry.ts', content)
      await chat.run('pnpm unit src/retry.ts', { state: 'failed' })
    },
    ask: () =>
      corrections.decide(CHAT, {
        source: 'run-end',
        turnId: 'turn-1',
        calls: [],
        stop: new AbortController().signal,
        messageTakenAt: null,
        messageWaiting: () => false
      })
  }
}

function pluginStart(cause: LoopWorkCause, operationId = 'o') {
  return {
    origin: { kind: 'plugin', pluginKey: 'lab.p', projectKey: PROJECT, operationId, leaseId: null },
    agent: 'claude',
    model: null,
    cause
  } as const
}

it('charges a nested pipeline and a Pi correction once each after their loop was stopped', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'quirky-nested-work-'))
  folders.push(folder)
  mkdirSync(join(folder, 'loops'))
  const plugins = pluginHost(folder, ['stage-1', CHAT, 'stage-2', 'chat-2'])
  const open = (agents?: ScriptedAgents) =>
    createNestedHarness(
      { config: LIMITED, database: new LoopDatabase(join(folder, 'loops')) },
      plugins.find,
      agents
    )
  const h = open()
  h.tools.readUsage.mockResolvedValue({
    providerSessionId: 'own-session',
    costUsd: 1,
    totalTokens: 0
  })
  await h.startTurn()

  // The loop's agent starts a run. A later tick of the plugin starts its stage, with no caller.
  const cause = h.work.causeOf(LOOP_AGENT)
  h.work.scopeRequested(PROJECT, 'scope-op', cause)
  h.work.scopeGranted(PROJECT, 'scope-op', LEASE)
  await expect(plugins.launch('stage-op', h.work, { leaseId: LEASE })).resolves.toMatchObject({
    status: 'started',
    sessionId: 'stage-1'
  })
  await expect(plugins.launch('chat-op', h.work, { cause })).resolves.toMatchObject({
    status: 'started',
    sessionId: CHAT
  })
  // asked again, both are the agents that run already
  await plugins.launch('stage-op', h.work, { leaseId: LEASE })
  await plugins.launch('chat-op', h.work, { cause })
  expect(plugins.launched).toEqual(['stage-1', CHAT])

  const chat = await failingChat({
    read: (sessionId) => h.work.readChat(sessionId),
    refusal: (sessionId) => h.work.correctionRefusal(sessionId)
  })
  await chat.fail('first\n')
  await expect(chat.ask()).resolves.toMatchObject({ action: 'correct' })

  await h.service.stop('loop-1', 'now')
  await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
  await vi.waitFor(() => expect(h.agents.stopped.toSorted()).toEqual([CHAT, 'stage-1']))
  expect(h.spentUsd()).toBe(1)
  expect(h.work.report('loop-1')).toMatchObject({ working: 0 })

  // Their usage only arrives now, more than once.
  h.agents.set('stage-1', { seen: 'exited', cost: { costUsd: 1.25, isPartial: false } })
  h.agents.set(CHAT, { seen: 'exited', cost: { costUsd: 0.5, isPartial: false } })
  for (const _ of [1, 2, 3]) {
    await h.work.refresh('loop-1', { readsAll: true })
  }
  expect(h.spentUsd()).toBe(2.75)
  expect(h.work.report('loop-1')).toMatchObject({ working: 0, unverified: 0 })
  expect(recordOf(h)).toMatchObject({
    outcome: 'stopped',
    total: { cost: { micros: 2_750_000 } },
    roles: { worker: { agent: 'claude' }, otherWorkers: true }
  })

  const refused = {
    status: 'refused',
    code: 'scope_denied',
    reason: expect.stringContaining('ended')
  }
  await expect(plugins.launch('stage-op-2', h.work, { leaseId: LEASE })).resolves.toEqual(refused)
  await expect(plugins.launch('chat-op-2', h.work, { cause })).resolves.toEqual(refused)
  await chat.fail('second\n')
  await expect(chat.ask()).resolves.toMatchObject({ action: 'finish', reason: 'stopped' })
  await h.service.shutdown()

  const later = open(h.agents)
  later.service.start()
  for (const _ of [1, 2]) {
    await later.work.refresh('loop-1', { readsAll: true })
  }
  expect(later.spentUsd()).toBe(2.75)
  await expect(plugins.launch('stage-op-2', later.work, { leaseId: LEASE })).resolves.toEqual(
    refused
  )
  expect(plugins.launched).toEqual(['stage-1', CHAT])
  expect(later.row().state).toBe('stopped')
})

it('starts nothing under a lease that ended while the loop was asked, and charges nothing', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'quirky-nested-work-'))
  folders.push(folder)
  const plugins = pluginHost(folder, ['stage-1'])
  const h = createNestedHarness({ config: LIMITED }, plugins.find)
  await h.startTurn()
  h.work.scopeRequested(PROJECT, 'scope-op', h.work.causeOf(LOOP_AGENT))
  h.work.scopeGranted(PROJECT, 'scope-op', LEASE)
  const begin = h.work.begin.bind(h.work)
  vi.spyOn(h.work, 'begin').mockImplementation(async (start) => {
    const admission = await begin(start)
    expect(admission).toMatchObject({ status: 'paid' })
    plugins.releaseLease()
    return admission
  })

  await expect(plugins.launch('stage-op', h.work, { leaseId: LEASE })).resolves.toMatchObject({
    status: 'refused',
    code: 'lease_denied'
  })
  expect(plugins.launched).toEqual([])
  expect(h.nested.openSessions()).toEqual([])
  await h.service.stop('loop-1', 'now')
})

it('still follows an agent that may run when the same request comes to nothing', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'quirky-nested-work-'))
  folders.push(folder)
  const plugins = pluginHost(folder, [])
  let found: FoundStart = 'unknown'
  const h = createNestedHarness({ config: adaptiveLoop() }, async () => found)
  await h.startTurn()
  h.work.scopeRequested(PROJECT, 'scope-op', h.work.causeOf(LOOP_AGENT))
  h.work.scopeGranted(PROJECT, 'scope-op', LEASE)
  const lost = await h.work.begin({
    ...pluginStart(NO_LOOP),
    origin: { ...pluginStart(NO_LOOP, 'stage-op').origin, pluginKey: PLUGIN_KEY, leaseId: LEASE }
  })
  if (lost.status === 'paid') {
    lost.run.lost()
  }
  const begin = h.work.begin.bind(h.work)
  vi.spyOn(h.work, 'begin').mockImplementation(async (start) => {
    const admission = await begin(start)
    plugins.releaseLease()
    return admission
  })
  await expect(plugins.launch('stage-op', h.work, { leaseId: LEASE })).resolves.toMatchObject({
    code: 'lease_denied'
  })
  expect(h.nested.openSessions()).toMatchObject([{ lastSeen: 'unknown', address: null }])

  found = 'missing'
  await h.work.refresh('loop-1')
  expect(h.nested.openSessions()).toEqual([])
  await h.service.shutdown()
})

describe('loops that nobody can read', () => {
  const leased = {
    ...pluginStart(NO_LOOP),
    origin: { ...pluginStart(NO_LOOP).origin, leaseId: LEASE }
  }

  it('hold up nothing when they never could be, because none can run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const folder = mkdtempSync(join(tmpdir(), 'quirky-nested-work-'))
    folders.push(folder)
    mkdirSync(join(folder, 'fork-loops'))
    writeFileSync(join(folder, 'fork-loops', 'loops.db'), 'no database '.repeat(100))
    const h = createNestedHarness({ config: LIMITED })
    const work = h.workOver(new LoopDatabase(folder))
    expect(work.causeOf(LOOP_AGENT)).toEqual(NO_LOOP)
    work.scopeRequested(PROJECT, 'scope-op', NO_LOOP)
    work.scopeGranted(PROJECT, 'scope-op', LEASE)
    work.scopeRefused(PROJECT, 'scope-op')
    await expect(work.begin(leased)).resolves.toEqual({ status: 'free' })
    await expect(work.readChat(CHAT)).resolves.toBeUndefined()
    expect(work.correctionRefusal(CHAT)).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('let nothing start uncounted once they were read', async () => {
    const h = createNestedHarness({ config: LIMITED })
    expect(h.work.causeOf(LOOP_AGENT)).toEqual(NO_LOOP)
    vi.spyOn(h.nested, 'openSessions').mockImplementation(() => {
      throw new Error('disk I/O error')
    })
    const cause = h.work.causeOf(LOOP_AGENT)
    expect(cause.problem).toContain('disk I/O error')
    await expect(h.work.begin(pluginStart(cause))).rejects.toThrow('disk I/O error')
    await expect(h.work.begin(leased)).rejects.toThrow('disk I/O error')
    // before the scope is granted, or its lease would be held for a run that never starts
    expect(() => h.work.scopeRequested(PROJECT, 'scope-op', NO_LOOP)).toThrow('disk I/O error')
  })

  it('refuse a plugin’s start as definitely as any other, so that it can be asked for again', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'quirky-nested-work-'))
    folders.push(folder)
    const plugins = pluginHost(folder, ['stage-1', 'chat-1'])
    const h = createNestedHarness({ config: LIMITED }, plugins.find)
    h.work.causeOf(LOOP_AGENT)
    const broken = vi.spyOn(h.nested, 'openSessions').mockImplementation(() => {
      throw new Error('disk I/O error')
    })
    const refused = {
      status: 'refused',
      code: 'scope_denied',
      reason: expect.stringContaining('disk I/O error')
    }
    const cause = h.work.causeOf(LOOP_AGENT)
    await expect(plugins.launch('chat-op', h.work, { cause })).resolves.toEqual(refused)
    const lease = { leaseId: LEASE }
    await expect(plugins.launch('stage-op', h.work, lease)).resolves.toEqual(refused)
    expect(plugins.launched).toEqual([])
    broken.mockRestore()
    await expect(plugins.launch('stage-op', h.work, lease)).resolves.toMatchObject({
      status: 'started'
    })
  })
})

describe('an agent that a loop pays for', () => {
  it('is refused once the cost limit is used up, but never to a person', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await expect(h.start('worker-1')).resolves.toBe('paid')
    h.agents.set('worker-1', { cost: { costUsd: 10, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })

    const usedUp = expect.stringContaining('used up its cost limit')
    await expect(h.start('worker-2')).resolves.toEqual(usedUp)
    await expect(h.start('worker-2')).resolves.toEqual(usedUp)
    expect(h.refusals()).toHaveLength(1)
    // what a started agent starts belongs to the same loop
    const worker = { ...LOOP_AGENT, paneKey: null, chatSessionId: 'worker-1' }
    await expect(h.start('worker-3', worker)).resolves.toEqual(usedUp)
    await expect(h.start('mine', { ...DESKTOP, chatSessionId: null })).resolves.toBe('free')
    await h.service.shutdown()
  })

  it('counts at once what it costs in later work, and is measured again when it rests', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await h.start('worker-1')
    const readAt = async (seen: 'idle' | 'working', costUsd: number) => {
      h.agents.set('worker-1', { seen, cost: { costUsd, isPartial: seen === 'working' } })
      await h.work.refresh('loop-1', { readsAll: true })
    }
    await readAt('idle', 1)
    await readAt('working', 1)
    await expect(h.start('worker-2')).resolves.toBe('paid')
    await readAt('working', 10)
    await expect(h.start('worker-3')).resolves.toContain('used up its cost limit')
    expect(h.work.correctionRefusal('worker-1')).toBe('cost-limit')
    await readAt('idle', 10)
    expect(h.spentUsd()).toBe(10)
    expect(h.budget().counts).toMatchObject({ estimated: 1, partial: 0 })
    await h.service.shutdown()
  })

  it('may start beside a judge call of unknown cost, which counts as the most it could cost', async () => {
    const h = createNestedHarness({ config: LIMITED })
    const round = { loopId: 'loop-1', reason: 'confirm' } as const
    const call = { kind: 'evaluator', signalId: 'rubric', timeoutMs: 1000 } as const
    const started = h.ledger.startCall(round, call)
    if (!started.ok) {
      throw new Error(started.refusal)
    }
    h.ledger.finishCall(round, started.opId, { usage: null, elapsedMs: 1000 })
    await h.startTurn()
    expect(h.budget()).toMatchObject({ unmeasured: [], costMicros: { spent: null } })

    await expect(h.start('worker-1')).resolves.toBe('paid')
    h.agents.set('worker-1', { cost: { costUsd: 9.8, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    await expect(h.start('worker-2')).resolves.toContain('used up its cost limit')
    await h.service.shutdown()
  })

  it('costs an unknown amount until someone can say, and stays unknown when it rests', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await h.start('worker-1')
    // while it works, others may still start beside it
    await expect(h.start('worker-2')).resolves.toBe('paid')
    h.agents.set('worker-1', { seen: 'idle' })
    h.agents.set('worker-2', { seen: 'idle', cost: { costUsd: 1, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    h.state.clock += 20_000
    await h.work.refresh('loop-1', { readsAll: true })
    await expect(h.start('worker-3')).resolves.toContain("can't tell what earlier work cost")
    const { unmeasured, costMicros } = h.budget()
    expect(costMicros).toMatchObject({ spent: 1_000_000, remainingIsUpperBound: true })
    expect(unmeasured).toMatchObject([{ kind: 'nested-run', n: 1 }])
    await h.service.shutdown()
  })

  it('holds back the next iteration of a loop with a cost limit while it works', async () => {
    const h = createNestedHarness({ config: LIMITED, checks: [FAIL, PASS] })
    h.tools.readUsage.mockResolvedValue({
      providerSessionId: 'own-session',
      costUsd: 0.1,
      totalTokens: 0
    })
    let polls = 0
    h.deps.sleep = async (ms) => {
      h.state.clock += ms
      polls += 1
      if (polls === 50) {
        expect(h.prompts).toHaveLength(1)
        h.agents.set('worker-1', { seen: 'idle', cost: { costUsd: 2, isPartial: false } })
      }
    }
    h.steps.push(async () => {
      await h.start('worker-1')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.service.resume('loop-1')
    await vi.waitFor(() => expect(h.row().state).toBe('completed'))
    expect(polls).toBeGreaterThanOrEqual(50)
    expect(h.prompts).toHaveLength(2)
    expect(h.spentUsd()).toBe(2.1)
  })

  it('is stopped with its loop, also when its start was still under way', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    h.agents.set('worker-1', { stops: false })
    await h.start('worker-1')
    const late = await h.work.begin({
      origin: { kind: 'direct', launchId: 'late' },
      agent: 'claude',
      model: null,
      cause: h.work.causeOf(LOOP_AGENT)
    })
    await h.service.stop('loop-1', 'now')
    await expect(h.start('worker-2')).resolves.toContain('has ended')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    if (late.status === 'paid') {
      await expect(late.run.started(chatAt('late'))).resolves.toBe(false)
    }
    await vi.waitFor(() => expect(h.agents.stopped.toSorted()).toEqual(['late', 'worker-1']))
    // nothing proved that the first one ended
    await vi.waitFor(() =>
      expect(h.work.report('loop-1')).toMatchObject({ working: 0, unverified: 1 })
    )
  })

  it('starts and goes on again with a loop that crashed while it was being stopped', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = createNestedHarness({ config: adaptiveLoop() })
    await h.startTurn()
    await h.start('worker-1')
    const settle = vi.spyOn(h.ledger, 'settleWorker').mockImplementation(() => {
      throw new Error('database is busy')
    })
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.row()).toMatchObject({ pauseReason: 'crashed' }))
    settle.mockRestore()
    warn.mockRestore()

    h.observeIteration.mockClear()
    h.agents.set('worker-1', { seen: 'idle', cost: { costUsd: 1, isPartial: false } })
    await h.startTurn()
    await expect(h.start('worker-2')).resolves.toBe('paid')
    expect(h.nested.openSessions('loop-1').map(({ stop }) => stop)).toEqual([null, null])
    await h.service.shutdown()
  })

  it('belongs to the race of the worker that started it, not to the attempt before', async () => {
    const worker = { paneKey: 'tab-9:leaf-9', ptyId: null, raceId: 'race-1' }
    const agents = new ScriptedAgents(async () => 'unknown')
    const h = nestedHarnessWith({ config: LIMITED }, agents, () => [worker])
    await h.startTurn()
    await h.start('worker-1', { ...LOOP_AGENT, paneKey: worker.paneKey })
    agents.set('worker-1', { seen: 'idle', cost: { costUsd: 3, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })

    const { state } = h.ledger.read(h.row())
    const race = raceSpending(state, { loopId: 'loop-1', id: 'race-1' })
    expect(race).toMatchObject({ micros: 3_000_000 })
    const attempt = h.ledger.attemptCost(h.row(), { n: 1, attempt: 0 })
    expect(attempt.operationIds).toHaveLength(1)
    expect(attempt.operationIds).not.toContain(race.operationIds[0])
    await h.service.shutdown()
  })

  it('charges a race worker’s start to its race only, once, when usage arrives late after a stop and a reopen', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'quirky-nested-work-'))
    folders.push(folder)
    mkdirSync(join(folder, 'loops'))
    const database = new LoopDatabase(join(folder, 'loops'))
    const worker = { paneKey: 'tab-9:leaf-9', ptyId: null, raceId: 'race-1' }
    const agents = new ScriptedAgents(async () => 'unknown')
    const h = nestedHarnessWith({ config: LIMITED, database }, agents, () => [worker])
    await h.startTurn()
    const raceCaller = { ...LOOP_AGENT, paneKey: worker.paneKey }
    expect(await h.start('race-worker', raceCaller)).toBe('paid')
    const cause = h.work.causeOf(raceCaller)
    // still outstanding when the loop stops: working, and nobody has read its cost
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    await vi.waitFor(() => expect(agents.stopped).toContain('race-worker'))

    // its final usage only arrives now, more than once
    agents.set('race-worker', { seen: 'exited', cost: { costUsd: 2, isPartial: false } })
    for (const _ of [1, 2, 3]) {
      await h.work.refresh('loop-1', { readsAll: true })
    }
    const race = () =>
      raceSpending(h.ledger.read(h.row()).state, { loopId: 'loop-1', id: 'race-1' })
    expect(race()).toMatchObject({ micros: 2_000_000 })
    const attempt = h.ledger.attemptCost(h.row(), { n: 1, attempt: 0 })
    expect(attempt.operationIds).not.toContain(race().operationIds[0])
    await h.service.shutdown()

    // a cold reopen is a new database on the same folder; charges are read from its ledger
    const reopenedDatabase = new LoopDatabase(join(folder, 'loops'))
    const reopenedStore = new LoopStore(reopenedDatabase, () => h.state.clock)
    const reopenedLedger = new LoopBudgetLedger(
      reopenedDatabase,
      new LoopBudgetStore(reopenedDatabase, () => h.state.clock),
      () => h.state.clock
    )
    const reopenedRow = reopenedStore.getLoop('loop-1')
    if (reopenedRow === null) {
      throw new Error('loop-1 missing after reopen')
    }
    const later = h.workOver(reopenedDatabase)
    for (const _ of [1, 2]) {
      await later.refresh('loop-1', { readsAll: true })
    }
    expect(
      raceSpending(reopenedLedger.read(reopenedRow).state, { loopId: 'loop-1', id: 'race-1' })
    ).toMatchObject({ micros: 2_000_000 })
    await expect(
      later.begin({
        origin: { kind: 'direct', launchId: 'launch-race-replacement' },
        agent: 'claude',
        model: null,
        cause
      })
    ).resolves.toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('has ended')
    })
  })

  it('may not loosen the limits of the loop that pays for it', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await h.start('worker-1')
    const worker = { ...LOOP_AGENT, paneKey: null, chatSessionId: 'worker-1' }
    const raise = (caller: LoopCaller) =>
      h.service.edit('loop-1', { caps: { maxCostUsd: 50 } }, {}, caller)
    const startedFor = h.work.startedFor(worker)
    expect(startedFor).toBe('loop-1')
    await expect(raise({ ...worker, startedFor })).rejects.toThrow("own agent can't")
    await expect(raise(DESKTOP)).resolves.toMatchObject({ config: { caps: { maxCostUsd: 50 } } })
    await h.service.shutdown()
  })

  it('goes on when its loop only stops after the iteration', async () => {
    const h = createNestedHarness({ config: adaptiveLoop(), checks: [FAIL] })
    h.steps.push(async () => {
      await h.start('worker-1')
      await h.service.stop('loop-1', 'after-iteration')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.service.resume('loop-1')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    expect(h.agents.stopped).toEqual([])
    h.agents.set('worker-1', { cost: { costUsd: 3, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    expect(h.spentUsd()).toBe(3)
  })

  it.each([
    [{ address: chatAt('stage-1') }, 1.5],
    ['missing', 0],
    ['unknown', null]
  ] as const)('is looked up when a crash lost its start, which finds %j', async (found, usd) => {
    const h = createNestedHarness({ config: LIMITED }, async () => found)
    h.agents.set('stage-1', { seen: 'idle', cost: { costUsd: 1.5, isPartial: false } })
    await h.startTurn()
    await h.work.begin(pluginStart(h.work.causeOf(LOOP_AGENT)))
    await h.service.shutdown()

    const later = createNestedHarness({ database: h.database }, h.agents.find, h.agents)
    await later.work.refresh('loop-1', { readsAll: true })
    const { counts, costMicros } = later.budget()
    if (usd === null) {
      expect(later.work.report('loop-1')).toMatchObject({ unverified: 1 })
      expect(costMicros.remainingIsUpperBound).toBe(true)
    } else {
      expect(costMicros.spent ?? 0).toBe(usd * 1_000_000)
      expect(Object.keys(later.work.report('loop-1').agents)).toHaveLength(usd === 0 ? 0 : 1)
    }
    expect(counts.unavailable).toBe(usd === null ? 2 : 1)
  })

  it('is stopped when it is only found after its loop was', async () => {
    let found: FoundStart = 'unknown'
    const h = createNestedHarness({ config: LIMITED }, async () => found)
    await h.startTurn()
    const lost = await h.work.begin(pluginStart(h.work.causeOf(LOOP_AGENT)))
    if (lost.status === 'paid') {
      lost.run.lost()
    }
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    expect(h.agents.stopped).toEqual([])
    found = { address: chatAt('late') }
    await h.work.refresh('loop-1')
    await vi.waitFor(() => expect(h.agents.stopped).toEqual(['late']))
    await vi.waitFor(() => expect(h.work.report('loop-1')).toMatchObject({ working: 0 }))
  })

  it('is charged for what it did since a loop agent told it to go on, also when that answer is lost', async () => {
    const h = createNestedHarness({ config: LIMITED }, async () => 'missing')
    await h.startTurn()
    h.agents.set('mine', { seen: 'idle', cost: { costUsd: 4, isPartial: false } })
    const goOn = (operationId: string) =>
      h.work.begin({
        ...pluginStart(h.work.causeOf(LOOP_AGENT), operationId),
        continues: chatAt('mine')
      })
    const refused = await goOn('one')
    if (refused.status === 'paid') {
      const during = h.work.refresh('loop-1', { readsAll: true })
      await during
      refused.run.notStarted()
    }
    expect(h.nested.sessionsOf('loop-1')).toEqual([])
    expect(h.budget().unmeasured).toEqual([])

    const lost = await goOn('two')
    if (lost.status === 'paid') {
      lost.run.lost()
    }
    h.agents.set('mine', { cost: { costUsd: 5.5, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    expect(h.nested.sessionsOf('loop-1')).toHaveLength(1)
    expect(h.spentUsd()).toBe(1.5)
    await h.service.shutdown()
  })

  it('is let go a minute after its loop ended, also when nobody knows what it cost', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await h.start('worker-1')
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    await vi.waitFor(() => expect(h.agents.stopped).toEqual(['worker-1']))
    h.agents.set('worker-1', { seen: 'idle' })
    await h.work.refresh('loop-1')
    const worker = { ...LOOP_AGENT, paneKey: null, chatSessionId: 'worker-1' }
    expect(h.work.correctionRefusal('worker-1')).toBe('stopped')
    await expect(h.start('worker-2', worker)).resolves.toContain('has ended')

    // later somebody goes on in the same chat
    h.state.clock += 60_000
    await h.work.refresh('loop-1')
    expect(h.work.correctionRefusal('worker-1')).toBeNull()
    await expect(h.start('worker-3', worker)).resolves.toBe('free')
    h.agents.set('worker-1', { seen: 'working', cost: { costUsd: 7, isPartial: false } })
    for (const _ of [1, 2]) {
      await h.work.refresh('loop-1', { readsAll: true })
    }
    expect(h.work.correctionRefusal('worker-1')).toBeNull()
    expect(h.work.report('loop-1')).toMatchObject({ working: 0 })
    expect(h.budget().unmeasured).toContainEqual(expect.objectContaining({ kind: 'nested-run' }))
  })

  it('stays one agent when the same request is made again in a later iteration', async () => {
    const h = createNestedHarness({ config: adaptiveLoop() })
    await h.startTurn()
    const start = (n: number) =>
      h.work.begin(
        pluginStart({
          payer: { loopId: 'loop-1', n, attempt: 0, raceId: null },
          isPerson: false,
          problem: null
        })
      )
    const first = await start(1)
    if (first.status === 'paid') {
      first.run.lost()
    }
    await expect(start(2)).resolves.toMatchObject({ status: 'paid' })
    expect(h.nested.sessionsOf('loop-1')).toMatchObject([{ n: 1 }])
    await h.service.shutdown()
  })

  it('is looked up again when its start could not be recorded', async () => {
    const h = createNestedHarness({ config: LIMITED }, async () => ({ address: chatAt('late') }))
    await h.startTurn()
    const admission = await h.work.begin(pluginStart(h.work.causeOf(LOOP_AGENT)))
    vi.spyOn(h.nested, 'session').mockImplementationOnce(() => {
      throw new Error('disk I/O error')
    })
    if (admission.status === 'paid') {
      await expect(admission.run.started()).rejects.toThrow('disk I/O error')
    }
    await h.work.refresh('loop-1')
    expect(h.nested.openSessions()).toMatchObject([
      { lastSeen: 'working', address: { sessionId: 'late' } }
    ])
    await h.service.shutdown()
  })

  it('is never said not to run while nobody knows', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    const cause = h.work.causeOf(LOOP_AGENT)
    const lost = await h.work.begin(pluginStart(cause))
    if (lost.status === 'paid') {
      lost.run.lost()
    }
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    await expect(h.work.begin(pluginStart(cause))).rejects.toMatchObject({
      code: 'agent_session_operation_unknown',
      message: expect.stringContaining('may already run')
    })
    await expect(h.work.begin(pluginStart(cause, 'other'))).resolves.toMatchObject({
      status: 'refused'
    })
  })

  it('is still starting for a minute after it did, across a restart, unless it was recognized', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    h.state.clock = Date.parse(chatAt('any').startedAt)
    h.agents.set('worker-1', { seen: 'unknown' })
    await h.start('worker-1')
    await h.work.refresh('loop-1')
    const restarted = h.workOver(h.database)
    h.state.clock += 59_000
    await restarted.refresh('loop-1')
    expect(restarted.report('loop-1')).toMatchObject({ working: 1, unverified: 0 })
    await expect(h.start('worker-2')).resolves.toBe('paid')
    h.state.clock += 1000
    await restarted.refresh('loop-1')
    expect(restarted.report('loop-1')).toMatchObject({ working: 1, unverified: 1 })
    await expect(h.start('worker-3')).resolves.toContain("can't tell what earlier work cost")
    await h.service.shutdown()
  })

  it('counts as one that worked on it once it started, also before anyone recognized it', async () => {
    const h = createNestedHarness({
      config: LIMITED,
      loop: { launchOverrides: { model: 'opus' } }
    })
    await h.startTurn()
    h.state.clock = Date.parse(chatAt('any').startedAt)
    h.agents.set('worker-1', { seen: 'unknown' })
    const admission = await h.work.begin(pluginStart(h.work.causeOf(LOOP_AGENT)))
    expect(recordOf(h).roles).toMatchObject({ worker: { model: 'opus' }, otherWorkers: false })
    if (admission.status === 'paid') {
      await admission.run.started(chatAt('worker-1'))
    }
    expect(recordOf(h).roles).toMatchObject({ worker: { model: null }, otherWorkers: true })
    await h.service.shutdown()
  })

  it('is unknown a minute after nobody recognized it any more', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await h.start('worker-1')
    await h.work.refresh('loop-1')
    h.agents.set('worker-1', { seen: 'unknown' })
    await expect(h.start('worker-2')).resolves.toBe('paid')
    h.state.clock += 60_000
    await expect(h.start('worker-3')).resolves.toContain("can't tell what earlier work cost")
    await h.service.shutdown()
  })

  it("doesn't pause its loop while its terminal closes, before anyone can say what it cost", async () => {
    const h = createNestedHarness({ config: LIMITED, checks: [FAIL, PASS] })
    h.tools.readUsage.mockResolvedValue({
      providerSessionId: 'own-session',
      costUsd: 0.1,
      totalTokens: 0
    })
    const cost = { costUsd: 2, isPartial: false }
    const states: NestedSeen[] = ['working', 'unknown', 'unknown', 'exited']
    h.deps.sleep = async (ms) => {
      h.state.clock += ms
      const seen = states.shift()
      if (seen) {
        h.agents.set('worker-1', { seen, cost })
      }
    }
    h.steps.push(async () => {
      await h.start('worker-1')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.service.resume('loop-1')
    await vi.waitFor(() => expect(['completed', 'paused']).toContain(h.row().state))
    expect(h.row()).toMatchObject({ state: 'completed' })
    expect(states).toEqual([])
    expect(h.spentUsd()).toBe(2.1)
  })

  it('is no business of a Standard loop', async () => {
    const h = createNestedHarness({})
    await h.startTurn()
    expect(h.work.payerOf(LOOP_AGENT)).toBeNull()
    await expect(h.start('worker-1')).resolves.toBe('free')
    await h.service.shutdown()
  })

  it('leaves the cost of its iteration unknown when that began before the loop had a budget', async () => {
    const h = createNestedHarness({ checks: [PASS] })
    const { adaptive, done } = adaptiveLoop()
    h.steps.push(async () => {
      await h.service.edit('loop-1', { adaptive, done }, {}, DESKTOP)
      await expect(h.start('worker-1')).resolves.toBe('paid')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.service.resume('loop-1')
    await vi.waitFor(() => expect(h.row().state).toBe('completed'))
    h.agents.set('worker-1', { seen: 'exited', cost: { costUsd: 1, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    expect(h.budget().counts).toMatchObject({ unavailable: 1 })
  })

  it('is refused nothing by a loop that a person turned into a Standard one', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    await h.start('worker-1')
    h.store.updateLoop('loop-1', { state: 'paused', pauseReason: 'user' })
    expect(h.work.chatRefusal('worker-1')).toBe('paused')
    await h.service.edit('loop-1', { adaptive: null }, {}, DESKTOP)
    expect(h.work.chatRefusal('worker-1')).toBeNull()
    await h.service.shutdown()
  })

  it('becomes the business of the person who continues its run after the loop ended', async () => {
    const h = createNestedHarness({ config: LIMITED })
    await h.startTurn()
    h.work.scopeRequested(PROJECT, 'scope-op', h.work.causeOf(LOOP_AGENT))
    h.work.scopeGranted(PROJECT, 'scope-op', LEASE)
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.row().state).toBe('stopped'))
    const stage = (operationId: string, isPerson: boolean) =>
      h.work.begin({
        origin: {
          kind: 'plugin',
          pluginKey: 'lab.p',
          projectKey: PROJECT,
          operationId,
          leaseId: LEASE
        },
        agent: 'claude',
        model: null,
        cause: { payer: null, isPerson, problem: null }
      })
    await expect(stage('one', false)).resolves.toMatchObject({ status: 'refused' })
    await expect(stage('one', true)).resolves.toEqual({ status: 'free' })
    await expect(stage('two', false)).resolves.toEqual({ status: 'free' })
  })
})

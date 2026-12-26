import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyAgentLaunchReplayRefusal } from '../../shared/agent-launch-replay-refusal'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { mapRuntimeError } from '../runtime/rpc/errors'
import { AGENT_LAUNCH_METHODS } from '../runtime/rpc/methods/agent-launch'
import {
  methodNamed,
  runtimeStub,
  setAgentLaunchRecordStore
} from '../runtime/rpc/methods/agent-launch.test-fixture'
import {
  bindLoopNestedWork,
  loopCallerFor
} from '../runtime/rpc/methods/fork-loops/service-binding'
import { createOrchestrationWorkerReleaseHarness } from '../runtime/rpc/methods/orchestration/worker/worker-release.test-support'
import { adaptiveLoop } from './loop-budget.test-support'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { createNestedHarness, DESKTOP, LOOP_AGENT } from './loop-nested-work.test-support'

const LIMITED = adaptiveLoop({ caps: { maxCostUsd: 5 } })
const EXISTING = { kind: 'existing', worktree: 'id:wt-7' }

afterEach(closeHarnessDatabases)

/** What the caller of a refused request is sent, and what every client takes it to prove. */
async function refusalOf(request: () => unknown, isRepeated = false) {
  const error = await Promise.resolve()
    .then(request)
    .then(
      () => null,
      (thrown: unknown) => mapRuntimeError('1', { runtimeId: 'host' }, thrown).error
    )
  return error && { ...error, proves: classifyAgentLaunchReplayRefusal(error, isRepeated) }
}

async function runningLoop() {
  const h = createNestedHarness({ config: LIMITED })
  await h.startTurn()
  return h
}

describe('an agent that a loop agent launches with a command', () => {
  const workers = createOrchestrationWorkerReleaseHarness()
  const folders: string[] = []
  afterEach(async () => {
    workers.cleanup()
    setAgentLaunchRecordStore(null)
    await Promise.all(folders.splice(0).map((each) => rm(each, { recursive: true, force: true })))
  })

  /** A host with loops, called from the terminal of the loop's agent unless `evidence` differs. */
  async function launcher(
    evidence: RpcContext['orchestrationCompatibilityEvidence'] = {
      paneKey: LOOP_AGENT.paneKey ?? undefined
    }
  ) {
    const h = await runningLoop()
    const folder = await mkdtemp(join(tmpdir(), 'quirky-loop-launch-'))
    folders.push(folder)
    setAgentLaunchRecordStore(await openTestAgentSessionRecordStore(folder))
    const stub = {
      ...runtimeStub({ terminalPaneKey: 'tab-9:leaf-9' }),
      getTerminalPaneKey: (handle: string) => (handle === 'term-0' ? LOOP_AGENT.paneKey : null)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements every runtime method reached by agent.launch.
    const runtime = stub as unknown as QuirkyRuntimeService
    bindLoopNestedWork(runtime, h.work)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch reads only the caller's pane from the evidence.
    const context = {
      runtime,
      caller: { kind: 'local-cli' },
      orchestrationCompatibilityEvidence: evidence
    } as RpcContext
    const day = Date.now()
    const replay = methodNamed(AGENT_LAUNCH_METHODS, 'agent.launchReplay')
    const legacy = methodNamed(AGENT_LAUNCH_METHODS, 'agent.launch')
    return {
      h,
      stub,
      context,
      launch: (id: number, options: { reuseTerminal?: { handle: string } } = {}) =>
        replay.handler(
          replay.params.parse({
            agent: 'claude',
            target: EXISTING,
            surface: 'terminal',
            ...options,
            operationId: `${day}-${String(id).padStart(32, '0')}`
          }),
          context
        ),
      launchWithoutId: () =>
        legacy.handler(
          legacy.params.parse({ agent: 'claude', target: EXISTING, surface: 'terminal' }),
          context
        )
    }
  }

  it('is charged to the loop, and refused before it starts once nothing is left', async () => {
    const { h, stub, launch, launchWithoutId } = await launcher()
    await launch(1)
    await launchWithoutId()
    expect(h.nested.sessionsOf('loop-1')).toMatchObject([
      { address: { surface: 'terminal', handle: 'term_1', paneKey: 'tab-9:leaf-9' } },
      { address: { handle: 'term_1' } }
    ])
    h.agents.set('term_1', { cost: { costUsd: 5, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })

    await expect(launch(2)).rejects.toThrow('used up its cost limit')
    await expect(launchWithoutId()).rejects.toThrow('used up its cost limit')
    expect(stub.createTerminal).toHaveBeenCalledTimes(2)
    await h.service.shutdown()
  })

  it('may start right after one that nobody can recognize yet, but not once that stays so', async () => {
    const { h, launch } = await launcher()
    h.state.clock = Date.now()
    h.agents.set('term_1', { seen: 'unknown' })
    await launch(1)
    await launch(2)
    expect(h.work.report('loop-1')).toMatchObject({ working: 2, unverified: 0 })
    h.state.clock += 61_000
    await expect(launch(3)).rejects.toThrow("can't tell what earlier work cost")
    expect(h.work.report('loop-1')).toMatchObject({ working: 0, unverified: 2 })
    await h.service.shutdown()
  })

  it('says for good that nothing started when its loop refuses, and starts under a new ID later', async () => {
    const { h, stub, launch, launchWithoutId } = await launcher()
    await h.start('worker-1')
    h.agents.set('worker-1', { cost: { costUsd: 5, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    const refusal = {
      code: 'loop_start_refused',
      message: expect.stringContaining('used up its cost limit'),
      data: expect.objectContaining({ effectsApplied: false }),
      proves: 'failed'
    }
    await expect(refusalOf(() => launch(1))).resolves.toMatchObject(refusal)
    await expect(refusalOf(launchWithoutId)).resolves.toMatchObject(refusal)

    h.service.edit('loop-1', { caps: { maxCostUsd: 50 } }, {}, DESKTOP)
    await expect(refusalOf(() => launch(1), true)).resolves.toMatchObject({
      ...refusal,
      data: { nextSteps: [expect.stringContaining('without --retry-launch')] }
    })
    expect(stub.createTerminal).not.toHaveBeenCalled()
    await expect(refusalOf(() => launch(2))).resolves.toBeNull()
    await h.service.shutdown()
  })

  it('is refused as definitely when its loops can no longer be read', async () => {
    const { h, launch } = await launcher()
    h.work.causeOf(LOOP_AGENT)
    vi.spyOn(h.nested, 'openSessions').mockImplementation(() => {
      throw new Error('disk I/O error')
    })
    await expect(refusalOf(() => launch(1))).resolves.toMatchObject({
      code: 'loop_start_refused',
      message: "Loops can't be read: disk I/O error"
    })
    const payer = { loopId: 'loop-1', n: 1, attempt: 0, raceId: null }
    const causeOf = vi.spyOn(h.work, 'causeOf')
    causeOf.mockReturnValueOnce({ payer, isPerson: false, problem: null })
    await expect(refusalOf(() => launch(2))).resolves.toMatchObject({
      code: 'loop_start_refused',
      message: "Loops can't record this start: disk I/O error"
    })
    causeOf.mockReturnValueOnce({ payer: null, isPerson: true, problem: null })
    await expect(refusalOf(() => launch(3))).resolves.toBeNull()
  })

  it('leaves nothing with the loop when it provably never started, and an unknown when it may have', async () => {
    const { h, stub, launch } = await launcher()
    stub.createTerminal.mockRejectedValueOnce(new Error('no launch command'))
    await expect(launch(1)).rejects.toThrow()
    expect(h.nested.sessionsOf('loop-1')).toEqual([])
    stub.createTerminal.mockImplementationOnce(async (_selector, options) => {
      const dispatched = options?.onPtySpawnDispatched
      if (typeof dispatched === 'function') {
        dispatched()
      }
      throw new Error('lost')
    })
    await expect(launch(2)).rejects.toThrow()
    expect(h.work.report('loop-1')).toMatchObject({ unverified: 1 })
    await h.service.shutdown()
  })

  it('counts it for a chat too, which only its session ID names', async () => {
    const { h, context, launch, launchWithoutId } = await launcher({ agentSessionId: 'worker-1' })
    expect(loopCallerFor(context).startedFor).toBeUndefined()
    await h.start('worker-1')
    expect(loopCallerFor(context)).toMatchObject({ startedFor: 'loop-1' })
    await launch(1)
    await launchWithoutId()
    expect(h.nested.sessionsOf('loop-1')).toHaveLength(3)
    await h.service.shutdown()
  })

  it('takes no terminal that was there before for an agent it started', async () => {
    const { h, launch } = await launcher()
    // the loop's own, and one that a person opened
    await launch(1, { reuseTerminal: { handle: 'term-0' } })
    await launch(2, { reuseTerminal: { handle: 'term-mine' } })
    expect(h.nested.sessionsOf('loop-1')).toEqual([])
    await launch(3)
    await launch(4, { reuseTerminal: { handle: 'term_1' } })
    expect(h.nested.sessionsOf('loop-1')).toHaveLength(1)
    await h.service.stop('loop-1', 'now')
    await vi.waitFor(() => expect(h.agents.stopped).toEqual(['term_1']))
  })

  it('counts an orchestration worker the same way', async () => {
    const h = await runningLoop()
    workers.setup()
    bindLoopNestedWork(workers.runtime, h.work)
    vi.spyOn(h.work, 'causeOf').mockReturnValue({
      payer: { loopId: 'loop-1', n: 1, attempt: 0, raceId: null },
      isPerson: false,
      problem: null
    })
    const worker = await workers.startWorker()
    expect(h.nested.sessionsOf('loop-1')).toMatchObject([
      { address: { surface: 'terminal', handle: 'term_worker', paneKey: workers.workerPaneKey } }
    ])
    workers.settle(worker.taskId, worker.dispatchId, 'succeeded')

    h.agents.set('term_worker', { cost: { costUsd: 5, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    const { calls } = vi.mocked(workers.runtime.createTerminal).mock
    const before = calls.length
    await expect(refusalOf(() => workers.startWorker())).resolves.toMatchObject({
      code: 'loop_start_refused',
      message: expect.stringContaining('used up its cost limit')
    })
    expect(calls).toHaveLength(before)
    await h.service.shutdown()
  })

  it('asks the loop again before its worker gets a follow-up', async () => {
    const h = await runningLoop()
    workers.setup()
    bindLoopNestedWork(workers.runtime, h.work)
    const payer = { loopId: 'loop-1', n: 1, attempt: 0, raceId: null }
    vi.spyOn(h.work, 'causeOf').mockReturnValue({ payer, isPerson: false, problem: null })
    const worker = await workers.startSettledWorker()
    await workers.call('orchestration.workerKeepOpen', {
      paneKey: workers.workerPaneKey,
      keep: true
    })
    h.agents.set('term_worker', { seen: 'idle', cost: { costUsd: 5, isPartial: false } })
    await h.work.refresh('loop-1', { readsAll: true })
    const followUp = {
      from: 'term_coord',
      to: `dispatch:${worker.dispatchId}`,
      subject: 'One more thing',
      body: 'Also run the tests.'
    }
    await expect(
      refusalOf(() => workers.call('orchestration.send', followUp))
    ).resolves.toMatchObject({
      code: 'loop_start_refused',
      message: expect.stringContaining('used up its cost limit')
    })
    expect(h.nested.sessionsOf('loop-1')).toMatchObject([{ lastSeen: 'idle' }])

    h.service.edit('loop-1', { caps: { maxCostUsd: 50 } }, {}, DESKTOP)
    await expect(workers.call('orchestration.send', followUp)).resolves.toHaveProperty(
      'followUpDispatchId'
    )
    expect(h.nested.sessionsOf('loop-1')).toMatchObject([{ lastSeen: 'working' }])
    await h.service.shutdown()
  })
})

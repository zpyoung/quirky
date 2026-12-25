import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext } from '../runtime/rpc/core'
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
import { createNestedHarness, LOOP_AGENT } from './loop-nested-work.test-support'

const LIMITED = adaptiveLoop({ caps: { maxCostUsd: 5 } })
const EXISTING = { kind: 'existing', worktree: 'id:wt-7' }

afterEach(closeHarnessDatabases)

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
            operationId: `${Date.now()}-${String(id).padStart(32, '0')}`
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
    await expect(workers.startWorker()).rejects.toThrow('used up its cost limit')
    expect(calls).toHaveLength(before)
    await h.service.shutdown()
  })
})

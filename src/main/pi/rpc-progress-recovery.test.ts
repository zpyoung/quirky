import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import { PiRpcProgressRecovery, type PiProgressMode } from './rpc-progress-recovery'
import { PiRpcTurns } from './rpc-turns'

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  return partial as JsonlRpcRecord
}

function failBash(observer: PiRpcProgressObserver, id: string, at: number): void {
  observer.tool(
    frame({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'bash',
      args: { command: 'pnpm test' }
    }),
    at
  )
  observer.tool(
    frame({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: 'bash',
      isError: true,
      result: { content: [{ type: 'text', text: '2 failing tests' }] }
    }),
    at + 1
  )
}

const idle = { working: false, stopped: false, ended: false }

function setup(
  mode: PiProgressMode | (() => PiProgressMode),
  deliver?: (text: string, key: string) => Promise<boolean>
) {
  const observed: string[] = []
  const said: string[] = []
  const observer = new PiRpcProgressObserver('session-1', {
    announce: (text) => observed.push(text)
  })
  let now = 1_000
  const recovery = new PiRpcProgressRecovery({
    observer,
    mode,
    announce: (text) => said.push(text),
    ...(deliver === undefined ? {} : { deliver }),
    now: () => now,
    cooldownMs: 60_000
  })
  return {
    observer,
    recovery,
    observed,
    said,
    advance: (ms: number) => {
      now += ms
    }
  }
}

describe('PiRpcProgressRecovery modes', () => {
  it('keeps plain Observe free of guidance while still announcing the stall', async () => {
    const { observer, recovery, observed } = setup('observe')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    const decision = await recovery.atBoundary(idle)
    expect(decision).toMatchObject({ kind: 'suppressed', reason: 'observe_mode' })
    expect(observed).toContain(
      'Observation: the same command keeps failing the same way. No action taken.'
    )
  })

  it('sends one guidance prompt in Advise and dedupes the same evidence on replay', async () => {
    const deliver = vi.fn(async (_text: string, _key: string) => true)
    const { observer, recovery, advance } = setup('advise', deliver)
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    const first = await recovery.atBoundary(idle)
    expect(first).toMatchObject({ kind: 'guidance', step: 'advice', reason: 'delivered' })
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0]?.[0]).toContain('Progress guidance:')
    expect(deliver.mock.calls[0]?.[0]).toContain('(3 times)')
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'already_delivered'
    })
    advance(61_000)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'already_delivered'
    })
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('stops advising the moment the mode goes off', async () => {
    let current: PiProgressMode = 'off'
    const deliver = vi.fn(async (_text: string, _key: string) => true)
    const { observer, recovery } = setup(() => current, deliver)
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'mode_off'
    })
    expect(deliver).not.toHaveBeenCalled()
    current = 'advise'
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'guidance' })
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('suppresses when there is no verified finding yet', async () => {
    const { observer, recovery } = setup(
      'advise',
      vi.fn(async () => true)
    )
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'no_verified_finding'
    })
  })
})

describe('PiRpcProgressRecovery suppression and fallback', () => {
  it('honors a stop and pending work at the boundary', async () => {
    const deliver = vi.fn(async (_text: string, _key: string) => true)
    const { observer, recovery } = setup('advise', deliver)
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary({ ...idle, stopped: true })).toMatchObject({
      kind: 'suppressed',
      reason: 'stop_requested'
    })
    expect(await recovery.atBoundary({ ...idle, working: true })).toMatchObject({
      kind: 'suppressed',
      reason: 'pending_work'
    })
    observer.tool(
      frame({
        type: 'tool_execution_start',
        toolCallId: 'open-1',
        toolName: 'bash',
        args: { command: 'pnpm test' }
      }),
      40
    )
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'pending_work'
    })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('falls back to display when no prompt path exists or it refuses', async () => {
    const missing = setup('advise')
    failBash(missing.observer, 'c1', 10)
    failBash(missing.observer, 'c2', 20)
    failBash(missing.observer, 'c3', 30)
    expect(await missing.recovery.atBoundary(idle)).toMatchObject({
      kind: 'fallback',
      reason: 'delivery_unavailable'
    })
    expect(missing.said.join('\n')).toContain('(shown here only; no prompt could be sent.)')

    const refused = setup(
      'advise',
      vi.fn(async (_text: string, _key: string) => false)
    )
    failBash(refused.observer, 'c1', 10)
    failBash(refused.observer, 'c2', 20)
    failBash(refused.observer, 'c3', 30)
    expect(await refused.recovery.atBoundary(idle)).toMatchObject({
      kind: 'fallback',
      reason: 'delivery_unavailable'
    })
  })
})

describe('PiRpcProgressRecovery bounded escalation', () => {
  it('climbs advice to alternative, then unavailable rungs, then an approval preview', async () => {
    const deliver = vi.fn(async (_text: string, _key: string) => true)
    const { observer, recovery, said, advance } = setup('recover', deliver)
    const fail = (id: string, at: number) => failBash(observer, id, at)
    fail('c1', 10)
    fail('c2', 20)
    fail('c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'guidance',
      step: 'advice'
    })
    advance(61_000)
    fail('c4', 40)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'guidance',
      step: 'alternative'
    })
    expect(deliver.mock.calls[1]?.[0]).toContain('Change one thing')
    advance(61_000)
    fail('c5', 50)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'fallback',
      step: 'consult',
      reason: 'capability_unavailable'
    })
    expect(said.join('\n')).toContain('independent consult is not available')
    advance(61_000)
    fail('c6', 60)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'fallback',
      step: 'fresh-context'
    })
    advance(61_000)
    fail('c7', 70)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'preview',
      step: 'restore',
      reason: 'approval_required'
    })
    expect(said.join('\n')).toContain('needs your decision')
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it('replays the same sanitized sequence to the same findings', () => {
    const first = new PiRpcProgressObserver('session-1')
    const second = new PiRpcProgressObserver('session-1')
    for (const observer of [first, second]) {
      failBash(observer, 'c1', 10)
      failBash(observer, 'c2', 20)
      failBash(observer, 'c3', 30)
    }
    expect(second.findings()).toEqual(first.findings())
    expect(first.findings()[0]).toMatchObject({
      pattern: 'identical-failure-retry',
      count: 3,
      status: 'open'
    })
  })
})

describe('PiRpcProgressRecovery through PiRpcTurns', () => {
  afterEach(async () => {
    await closeProviderTimelineRigs()
  })

  it.each(['observe', 'advise'] as const)(
    'acts only at the idle boundary in %s mode',
    async (mode) => {
      const rig = await openProviderTimelineRig({ agent: 'pi', sessionId: 'session-timeline' })
      const observer = new PiRpcProgressObserver('session-1', {
        workspacePath: '/host/folder',
        announce: () => {}
      })
      let turns!: PiRpcTurns
      let recovery: PiRpcProgressRecovery | undefined
      const lane = new JsonlRpcTimelineLane({
        sink: rig.sink,
        sessionId: 'session-timeline',
        agent: 'pi',
        generation: 'generation-1',
        namespace: 'session-timeline',
        pauseReading: vi.fn(),
        resumeReading: vi.fn(),
        onInputAccepted: vi.fn(),
        onFailed: vi.fn()
      })
      const send = vi.fn(async (_frame: Record<string, unknown>) => {})
      const request = vi.fn(async (_command: string): Promise<unknown> => ({
        sessionFile: '/host/session.jsonl',
        isStreaming: false,
        isCompacting: false,
        pendingMessageCount: 0
      }))
      const idleSeen = vi.fn()
      turns = new PiRpcTurns({
        lane,
        generation: 'generation-1',
        send,
        request,
        settled: vi.fn(),
        failed: vi.fn(),
        idle: idleSeen,
        progress: observer,
        boundary: () => {
          void recovery?.atBoundary({
            working: turns.working,
            stopped: turns.stopSignal.aborted,
            ended: turns.hasEnded()
          })
        },
        objectiveChanged: () => recovery?.newObjective()
      })
      recovery = new PiRpcProgressRecovery({
        observer,
        mode,
        announce: () => {},
        deliver: async (text, key) => {
          const outcome = await turns.submit(`progress-guidance:${key.slice(0, 8)}`, 900, {
            type: 'prompt',
            message: text
          })
          return outcome.state === 'admitted' || outcome.state === 'accepted'
        }
      })
      try {
        await turns.submit('send-1', 100, { type: 'prompt', message: 'hello' })
        turns.receive({ type: 'response', command: 'prompt', success: true })
        turns.receive({ type: 'agent_start' })
        for (const [id, at] of [
          ['c1', 10],
          ['c2', 20],
          ['c3', 30]
        ] as const) {
          void at
          turns.receive(
            frame({
              type: 'tool_execution_start',
              toolCallId: id,
              toolName: 'bash',
              args: { command: 'pnpm test' }
            })
          )
          turns.receive(
            frame({
              type: 'tool_execution_end',
              toolCallId: id,
              toolName: 'bash',
              isError: true,
              result: { content: [{ type: 'text', text: '2 failing tests' }] }
            })
          )
        }
        turns.receive({ type: 'agent_settled' })
        await vi.waitFor(() => expect(idleSeen).toHaveBeenCalled())
        await vi.waitFor(() =>
          expect(recovery.decisions().at(-1)).toMatchObject({
            kind: mode === 'observe' ? 'suppressed' : 'guidance'
          })
        )
        lane.flush()
        if (mode === 'observe') {
          expect(send.mock.calls).toHaveLength(1)
        } else {
          expect(send.mock.calls).toHaveLength(2)
          expect(send.mock.calls[1]?.[0]).toMatchObject({ type: 'prompt' })
          expect(send.mock.calls[1]?.[0].message).toContain('Progress guidance:')
        }
      } finally {
        turns.end()
        lane.dispose()
      }
    }
  )
})

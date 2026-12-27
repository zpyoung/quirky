import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import { matchProgressEvents } from '../../packages/plugin-sdk/progress-matcher'
import { PiRpcTurns } from './rpc-turns'

const SECRET = 'sk-secret-token-value'

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  return partial as JsonlRpcRecord
}

function bash(
  observer: PiRpcProgressObserver,
  id: string,
  command: string,
  failed: boolean,
  at: number
) {
  observer.tool(
    frame({ type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args: { command } }),
    at
  )
  observer.tool(
    frame({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: 'bash',
      isError: failed,
      result: { content: [{ type: 'text', text: failed ? '2 failing tests' : 'ok' }] }
    }),
    at + 1
  )
}

describe('PiRpcProgressObserver', () => {
  it('flags identical failing commands and never keeps the command text', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    bash(observer, 'c1', `pnpm test ${SECRET}`, true, 1)
    bash(observer, 'c2', `pnpm test ${SECRET}`, true, 10)
    bash(observer, 'c3', `pnpm test ${SECRET}`, true, 20)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    expect(JSON.stringify(observer.events())).not.toContain(SECRET)
    expect(JSON.stringify(observer.findings())).not.toContain(SECRET)
  })

  it('drops retained evidence the moment observation turns off and never revives it', () => {
    let enabled = true
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      enabled: () => enabled
    })
    bash(observer, 'c1', 'pnpm test', true, 1)
    bash(observer, 'c2', 'pnpm test', true, 10)
    bash(observer, 'c3', 'pnpm test', true, 20)
    expect(observer.findings()).toHaveLength(1)
    enabled = false
    observer.revoke()
    expect(observer.isEnabled()).toBe(false)
    expect(observer.isRevokedEmpty()).toBe(true)
    expect(observer.events()).toEqual([])
    expect(observer.findings()).toEqual([])
    enabled = true
    expect(observer.isRevokedEmpty()).toBe(true)
    expect(observer.events()).toEqual([])
    bash(observer, 'c4', 'pnpm test', true, 30)
    bash(observer, 'c5', 'pnpm test', true, 40)
    bash(observer, 'c6', 'pnpm test', true, 50)
    expect(observer.isRevokedEmpty()).toBe(false)
    expect(observer.events()).toHaveLength(3)
    expect(observer.findings()).toHaveLength(1)
  })

  it('does not flag a retry after an edit changed the source', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    bash(observer, 'c1', 'pnpm test', true, 1)
    bash(observer, 'c2', 'pnpm test', true, 10)
    observer.tool(
      frame({
        type: 'tool_execution_start',
        toolCallId: 'e1',
        toolName: 'edit',
        args: { path: 'src/a.ts', edits: [{ oldText: 'x', newText: 'y' }] }
      }),
      20
    )
    observer.tool(
      frame({
        type: 'tool_execution_end',
        toolCallId: 'e1',
        toolName: 'edit',
        isError: false,
        result: {
          content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in src/a.ts.' }]
        }
      }),
      21
    )
    bash(observer, 'c3', 'pnpm test', true, 30)
    expect(observer.findings()).toEqual([])
  })

  it('flags unchanged rereads but not a reread after the file changed', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    const read = (id: string, text: string, at: number) => {
      observer.tool(
        frame({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'read',
          args: { path: 'src/a.ts' }
        }),
        at
      )
      observer.tool(
        frame({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'read',
          isError: false,
          result: { content: [{ type: 'text', text }] }
        }),
        at + 1
      )
    }
    read('r1', 'line one', 1)
    read('r2', 'line one', 10)
    read('r3', 'line one', 20)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['unchanged-read'])
    const changed = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    const readChanged = (id: string, text: string, at: number) => {
      changed.tool(
        frame({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'read',
          args: { path: 'src/a.ts' }
        }),
        at
      )
      changed.tool(
        frame({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'read',
          isError: false,
          result: { content: [{ type: 'text', text }] }
        }),
        at + 1
      )
    }
    readChanged('r1', 'line one', 1)
    readChanged('r2', 'line one', 10)
    readChanged('r3', 'line two', 20)
    expect(changed.findings()).toEqual([])
  })

  it('starts a fresh window on a new user request', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    bash(observer, 'c1', 'pnpm test', true, 1)
    bash(observer, 'c2', 'pnpm test', true, 10)
    observer.newObjective()
    bash(observer, 'c3', 'pnpm test', true, 20)
    expect(observer.findings()).toEqual([])
  })

  it('replays captured events to the same findings, with an incomplete suffix named', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    bash(observer, 'c1', 'pnpm test src/retry.ts', true, 1)
    bash(observer, 'c2', 'pnpm test src/retry.ts', true, 10)
    bash(observer, 'c3', 'pnpm test src/retry.ts', true, 20)
    observer.tool(
      frame({
        type: 'tool_execution_start',
        toolCallId: 'd1',
        toolName: 'Agent',
        args: { description: 'review the retry', subagent_type: 'reviewer' }
      }),
      25
    )
    observer.tool(
      frame({
        type: 'tool_execution_end',
        toolCallId: 'd1',
        toolName: 'Agent',
        isError: false,
        result: { content: [{ type: 'text', text: 'reviewed' }] }
      }),
      26
    )
    observer.tool(frame({ type: 'tool_execution_start' }), 28)
    bash(observer, 'c4', 'pnpm test src/retry.ts', true, 30)
    const live = observer.findings()
    expect(live.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    const captured = observer.events()
    expect(JSON.stringify(captured)).not.toContain('pnpm test src/retry.ts')
    const replayed = matchProgressEvents(captured, { ending: 'running' })
    expect(
      replayed.findings.map(({ pattern, status, evidence }) => ({ pattern, status, evidence }))
    ).toEqual(live.map(({ pattern, status, evidence }) => ({ pattern, status, evidence })))
    const incomplete = matchProgressEvents(captured.slice(0, -1), { ending: 'incomplete' })
    expect(incomplete.coverage.complete).toBe(false)
    expect(incomplete.coverage.gaps).toContain('incomplete-suffix')
  })

  it('does not flag the same command running in a changed directory', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    const bashIn = (id: string, cwd: string, at: number) => {
      observer.tool(
        frame({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'bash',
          args: { command: 'pnpm test', cwd }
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
    bashIn('c1', '/host/folder/a', 1)
    bashIn('c2', '/host/folder/b', 10)
    bashIn('c3', '/host/folder/a', 20)
    bashIn('c4', '/host/folder/b', 30)
    expect(observer.findings()).toEqual([])
    const replayed = matchProgressEvents(observer.events(), { ending: 'running' })
    expect(replayed.findings).toEqual([])
  })

  it('flags A-B-A edit alternation live and in replay', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    const edit = (id: string, text: string, at: number) => {
      observer.tool(
        frame({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'edit',
          args: { path: 'src/a.ts', edits: [{ oldText: 'x', newText: text }] }
        }),
        at
      )
      observer.tool(
        frame({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'edit',
          isError: false,
          result: { content: [{ type: 'text', text: 'ok' }] }
        }),
        at + 1
      )
    }
    edit('e1', 'one', 1)
    edit('e2', 'two', 10)
    edit('e3', 'one', 20)
    const live = observer.findings()
    expect(live.map(({ pattern }) => pattern)).toEqual(['alternation'])
    const replayed = matchProgressEvents(observer.events(), { ending: 'running' })
    expect(
      replayed.findings.map(({ pattern, status, evidence }) => ({ pattern, status, evidence }))
    ).toEqual(live.map(({ pattern, status, evidence }) => ({ pattern, status, evidence })))
  })
  it('reports elapsed time without a verified gain only when a threshold is supplied', () => {
    const on = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      unverifiedMs: 60_000
    })
    bash(on, 'c1', 'make a', true, 0)
    bash(on, 'c2', 'make b', true, 61_000)
    expect(on.findings()).toEqual([
      expect.objectContaining({
        pattern: 'spend-without-gain',
        confidence: 'low',
        missingEvidence: ['cost', 'check-delta']
      })
    ])
    const off = new PiRpcProgressObserver('session-2', { workspacePath: '/host/folder' })
    bash(off, 'c1', 'make a', true, 0)
    bash(off, 'c2', 'make b', true, 61_000)
    expect(off.findings()).toEqual([])
  })

  it('does not accumulate unverified time across a known turn idle', () => {
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      unverifiedMs: 60_000
    })
    bash(observer, 'c1', 'make a', true, 0)
    observer.idle(30_000)
    bash(observer, 'c2', 'make b', true, 61_000)
    expect(observer.findings().filter(({ pattern }) => pattern === 'spend-without-gain')).toEqual(
      []
    )
    const control = new PiRpcProgressObserver('session-2', {
      workspacePath: '/host/folder',
      unverifiedMs: 60_000
    })
    bash(control, 'c1', 'make a', true, 0)
    bash(control, 'c2', 'make b', true, 61_000)
    expect(control.findings().map(({ pattern }) => pattern)).toEqual(['spend-without-gain'])
  })

  it('ingests verified checkpoint deltas once per reference and resets per objective', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    expect(observer.noteCheckpointDelta('improved', 'rev-1', 10)).toBe(true)
    expect(observer.noteCheckpointDelta('improved', 'rev-1', 20)).toBe(false)
    expect(observer.noteCheckpointDelta('unchanged', 'rev-2', 30)).toBe(true)
    expect(observer.noteCheckpointDelta('worse', '', 40)).toBe(false)
    const notes = observer.events().filter((event) => event.kind === 'check')
    expect(notes.map(({ actor, checkDelta }) => ({ actor, checkDelta }))).toEqual([
      { actor: 'host', checkDelta: 'improved' },
      { actor: 'host', checkDelta: 'unchanged' }
    ])
    observer.newObjective()
    expect(observer.noteCheckpointDelta('unchanged', 'rev-2', 50)).toBe(true)
  })

  it('emits no checkpoint note while observation is disabled', () => {
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      enabled: () => false
    })
    expect(observer.noteCheckpointDelta('improved', 'rev-1', 10)).toBe(false)
    expect(observer.events()).toEqual([])
  })

  it('ignores malformed frames without throwing', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    expect(() => observer.tool(frame({ type: 'tool_execution_start' }), 1)).not.toThrow()
    expect(observer.findings()).toEqual([])
  })
})

describe('PiRpcProgressObserver workspace and announcements', () => {
  it('treats a missing cwd as the known session workspace, and only null as unknown', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder/' })
    bash(observer, 'c1', 'pnpm test', true, 1)
    observer.tool(
      frame({
        type: 'tool_execution_start',
        toolCallId: 'c2',
        toolName: 'bash',
        args: { command: 'pnpm test', cwd: '/host/folder' }
      }),
      10
    )
    observer.tool(
      frame({
        type: 'tool_execution_end',
        toolCallId: 'c2',
        toolName: 'bash',
        isError: true,
        result: { content: [{ type: 'text', text: '2 failing tests' }] }
      }),
      11
    )
    bash(observer, 'c3', 'pnpm test', true, 20)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])

    const unknown = new PiRpcProgressObserver('session-1')
    bash(unknown, 'c1', 'pnpm test', true, 1)
    bash(unknown, 'c2', 'pnpm test', true, 10)
    bash(unknown, 'c3', 'pnpm test', true, 20)
    expect(unknown.findings()).toEqual([])
    expect(unknown.events().every((event) => event.input === null)).toBe(true)
  })

  it('announces a stall and its relevant recovery, and nothing else', () => {
    const texts: string[] = []
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      announce: (text) => texts.push(text)
    })
    bash(observer, 'c1', 'pnpm test', true, 1)
    bash(observer, 'c2', 'pnpm test', true, 10)
    expect(texts).toEqual([])
    bash(observer, 'c3', 'pnpm test', true, 20)
    bash(observer, 'c4', 'pnpm test', true, 30)
    expect(texts).toEqual([
      'Observation: the same command keeps failing the same way. No action taken.'
    ])
    bash(observer, 'c5', 'pnpm test', false, 40)
    expect(texts).toEqual([
      'Observation: the same command keeps failing the same way. No action taken.',
      'Observation: progress recovered (identical-failure-retry). No action taken.'
    ])
    expect(observer.findings()[0]?.status).toBe('recovered')
  })
})

describe('PiRpcProgressObserver through PiRpcTurns', () => {
  afterEach(async () => {
    await closeProviderTimelineRigs()
  })

  it('sees tool frames on the host path and steers nothing', async () => {
    const rig = await openProviderTimelineRig({ agent: 'pi', sessionId: 'session-timeline' })
    const texts: string[] = []
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      announce: (text) => texts.push(text)
    })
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
    const turns = new PiRpcTurns({
      lane,
      generation: 'generation-1',
      send,
      request,
      settled: vi.fn(),
      failed: vi.fn(),
      idle: vi.fn(),
      progress: observer
    })
    try {
      await turns.submit('send-1', 100, { type: 'prompt', message: 'hello' })
      turns.receive({ type: 'response', command: 'prompt', success: true })
      turns.receive({ type: 'agent_start' })
      const sendsAfterStart = send.mock.calls.length
      const requestsAfterStart = request.mock.calls.length
      for (const [id, at] of [
        ['c1', 1],
        ['c2', 10],
        ['c3', 20]
      ] as const) {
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
        void at
      }
      expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
      expect(texts).toEqual([
        'Observation: the same command keeps failing the same way. No action taken.'
      ])
      expect(send.mock.calls.length).toBe(sendsAfterStart)
      expect(request.mock.calls.length).toBe(requestsAfterStart)
    } finally {
      turns.end()
      lane.dispose()
    }
  })
})

describe('PiRpcProgressObserver enabled gate', () => {
  it('retains nothing while off and starts empty on re-enable', () => {
    let on = true
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      enabled: () => on
    })
    bash(observer, 'c1', 'pnpm test', true, 10)
    bash(observer, 'c2', 'pnpm test', true, 20)
    bash(observer, 'c3', 'pnpm test', true, 30)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    on = false
    expect(observer.findings()).toEqual([])
    expect(observer.events()).toEqual([])
    bash(observer, 'c4', 'pnpm test', true, 40)
    bash(observer, 'c5', 'pnpm test', true, 50)
    bash(observer, 'c6', 'pnpm test', true, 60)
    expect(observer.findings()).toEqual([])
    on = true
    // No stale history survives the off window: the same failures must recur to flag again.
    expect(observer.findings()).toEqual([])
    bash(observer, 'c7', 'pnpm test', true, 70)
    bash(observer, 'c8', 'pnpm test', true, 80)
    bash(observer, 'c9', 'pnpm test', true, 90)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
  })

  it('starts inert when constructed while off', () => {
    let on = false
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      enabled: () => on
    })
    bash(observer, 'c1', 'pnpm test', true, 10)
    bash(observer, 'c2', 'pnpm test', true, 20)
    bash(observer, 'c3', 'pnpm test', true, 30)
    expect(observer.findings()).toEqual([])
    expect(observer.events()).toEqual([])
    on = true
    bash(observer, 'c4', 'pnpm test', true, 40)
    bash(observer, 'c5', 'pnpm test', true, 50)
    bash(observer, 'c6', 'pnpm test', true, 60)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
  })
})

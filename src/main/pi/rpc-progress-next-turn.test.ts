import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import {
  PiRpcProgressRecovery,
  type PiProgressDecision,
  type PiProgressGuardState,
  type PiProgressMode
} from './rpc-progress-recovery'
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

const idle = { working: false, stopped: false, ended: false, compacting: false }

type Offers = {
  guard?: () => Promise<PiProgressGuardState>
  consultAvailable?: boolean
  checkpointPreview?: () => Promise<string | null>
  priorEvidence?: string[]
}

function setup(mode: PiProgressMode | (() => PiProgressMode), offers: Offers = {}) {
  const observed: string[] = []
  const said: string[] = []
  const observer = new PiRpcProgressObserver('session-1', {
    workspacePath: '/host/folder',
    announce: (text) => observed.push(text)
  })
  let now = 1_000
  const live: { stopped: boolean; pending: boolean | null } = { stopped: false, pending: false }
  const recovery = new PiRpcProgressRecovery({
    observer,
    mode,
    announce: (text) => said.push(text),
    ...(offers.consultAvailable === undefined
      ? {}
      : { consultAvailable: () => offers.consultAvailable === true }),
    ...(offers.checkpointPreview === undefined
      ? {}
      : { checkpointPreview: offers.checkpointPreview }),
    ...(offers.priorEvidence === undefined
      ? {}
      : { priorEvidence: () => offers.priorEvidence ?? [] }),
    ...(offers.guard === undefined
      ? {
          guard: async () => ({
            stopped: live.stopped,
            mode: typeof mode === 'function' ? mode() : mode,
            scope: observer.objectiveScope(),
            verificationPending: live.pending
          })
        }
      : { guard: offers.guard }),
    now: () => now,
    cooldownMs: 60_000
  })
  return {
    observer,
    recovery,
    observed,
    said,
    live,
    advance: (ms: number) => {
      now += ms
    }
  }
}

/** Feeds one more identical failure per boundary, each past the cooldown: new evidence each time. */
async function climb(
  observer: PiRpcProgressObserver,
  recovery: PiRpcProgressRecovery,
  advance: (ms: number) => void,
  ids: string[]
): Promise<PiProgressDecision[]> {
  const out: PiProgressDecision[] = []
  let at = 10
  for (const id of ids) {
    failBash(observer, id, at)
    at += 10
    advance(61_000)
    out.push(await recovery.atBoundary(idle))
  }
  return out
}

describe('PiRpcProgressRecovery next-turn consumption', () => {
  afterEach(async () => {
    await closeProviderTimelineRigs()
  })

  async function harness(mode: PiProgressMode, guarded: boolean = true, offers: Offers = {}) {
    const base = setup(mode, offers)
    const rig = await openProviderTimelineRig({ agent: 'pi', sessionId: 'session-timeline' })
    const sent: JsonlRpcRecord[] = []
    const idleSeen = vi.fn()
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
    let turns!: PiRpcTurns
    const recovery = guarded
      ? base.recovery
      : new PiRpcProgressRecovery({
          observer: base.observer,
          mode,
          announce: (text) => base.said.push(text)
        })
    turns = new PiRpcTurns({
      lane,
      generation: 'generation-1',
      send: async (frame: JsonlRpcRecord) => {
        sent.push(frame)
      },
      request: async () => ({
        sessionFile: '/host/session.jsonl',
        isStreaming: false,
        isCompacting: false,
        pendingMessageCount: 0
      }),
      settled: vi.fn(),
      failed: vi.fn(),
      idle: idleSeen,
      progress: base.observer,
      boundary: () => {
        void recovery.atBoundary({
          working: turns.working,
          stopped: turns.stopSignal.aborted,
          ended: turns.hasEnded(),
          compacting: turns.isCompacting()
        })
      },
      objectiveChanged: () => recovery.newObjective(),
      turnGuidance: () => recovery
    })
    async function send(id: string, message: string, continuation: boolean = false) {
      await turns.submit(id, 100, { type: 'prompt', message }, undefined, continuation)
      turns.receive({ type: 'response', command: 'prompt', success: true })
    }
    async function stall(
      expectedKind: string,
      commands: string[] = ['pnpm test', 'pnpm test', 'pnpm test']
    ) {
      await send('send-1', 'hello')
      turns.receive({ type: 'agent_start' })
      let index = 0
      for (const command of commands) {
        index += 1
        turns.receive(
          frame({
            type: 'tool_execution_start',
            toolCallId: `c${index}`,
            toolName: 'bash',
            args: { command }
          })
        )
        turns.receive(
          frame({
            type: 'tool_execution_end',
            toolCallId: `c${index}`,
            toolName: 'bash',
            isError: true,
            result: { content: [{ type: 'text', text: '2 failing tests' }] }
          })
        )
      }
      turns.receive({ type: 'agent_settled' })
      await vi.waitFor(() => expect(idleSeen).toHaveBeenCalled())
      await vi.waitFor(() =>
        expect(recovery.decisions().at(-1)).toMatchObject({ kind: expectedKind })
      )
    }
    return {
      turns,
      observer: base.observer,
      recovery,
      said: base.said,
      live: base.live,
      sent,
      send,
      stall,
      dispose: () => {
        turns.end()
        lane.dispose()
      }
    }
  }

  it('attaches displayed Advise guidance to the next authorized send exactly once', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      expect(h.said).toHaveLength(1)
      await h.send('send-2', 'continue', true)
      expect(h.sent).toHaveLength(2)
      const carried = h.sent.at(-1)
      expect(typeof carried?.message).toBe('string')
      expect(String(carried?.message)).toContain('Progress guidance:')
      expect(String(carried?.message)).toContain('(3 times)')
      expect(String(carried?.message)).toMatch(/continue$/)
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'consumed')
      ).toHaveLength(1)
      await h.send('send-3', 'again', true)
      expect(h.sent.at(-1)?.message).toBe('again')
    } finally {
      h.dispose()
    }
  })

  it('never attaches in Observe or Off', async () => {
    for (const mode of ['observe', 'off'] as const) {
      const h = await harness(mode)
      try {
        await h.stall('suppressed')
        await h.send('send-2', 'continue', true)
        expect(h.sent.at(-1)?.message).toBe('continue')
        expect(h.recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
        expect(h.recovery.decisions().some((decision) => decision.kind === 'displayed')).toBe(false)
      } finally {
        h.dispose()
      }
    }
  })

  it('leaves clean and changed-argument runs untouched', async () => {
    const clean = await harness('advise')
    try {
      await clean.stall('suppressed', ['pnpm test a', 'pnpm test b', 'pnpm test c'])
      expect(clean.said).toEqual([])
      await clean.send('send-2', 'continue')
      expect(clean.sent.at(-1)?.message).toBe('continue')
    } finally {
      clean.dispose()
    }
  })
  it('keeps an active correction as the one controller while verification is pending', async () => {
    const h = await harness('advise')
    try {
      h.live.pending = true
      await h.stall('suppressed')
      expect(h.recovery.decisions().at(-1)).toMatchObject({ reason: 'verification_pending' })
      expect(h.said).toEqual([])
      await h.send('send-2', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      h.live.pending = false
      expect(await h.recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed' })
      h.live.pending = true
      await h.send('send-3', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      h.live.pending = false
      await h.send('send-4', 'continue', true)
      expect(String(h.sent.at(-1)?.message)).toContain('Progress guidance:')
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'consumed')
      ).toHaveLength(1)
    } finally {
      h.dispose()
    }
  })

  it('coalesces duplicate delayed wakes into the one consumed reservation', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      await h.send('send-2', 'continue', true)
      expect(String(h.sent.at(-1)?.message)).toContain('Progress guidance:')
      expect(await h.recovery.atBoundary(idle)).toMatchObject({ reason: 'evidence_unchanged' })
      await h.send('send-3', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.sent).toHaveLength(3)
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'consumed')
      ).toHaveLength(1)
    } finally {
      h.dispose()
    }
  })

  it('arbitrates a pending correction against duplicate delayed wakes with one owner', async () => {
    const h = await harness('advise')
    try {
      h.live.pending = true
      await h.stall('suppressed')
      expect(h.recovery.decisions().at(-1)).toMatchObject({ reason: 'verification_pending' })
      // Duplicate delayed wakes while the correction owns the turn burn nothing.
      expect(await h.recovery.atBoundary(idle)).toMatchObject({
        kind: 'suppressed',
        reason: 'verification_pending'
      })
      expect(await h.recovery.atBoundary(idle)).toMatchObject({
        kind: 'suppressed',
        reason: 'verification_pending'
      })
      expect(h.said).toEqual([])
      h.live.pending = false
      expect(await h.recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed', step: 'advice' })
      expect(await h.recovery.atBoundary(idle)).toMatchObject({
        kind: 'suppressed',
        reason: 'evidence_unchanged'
      })
      await h.send('send-2', 'continue', true)
      expect(String(h.sent.at(-1)?.message)).toContain('Progress guidance:')
      await h.send('send-3', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'displayed')
      ).toHaveLength(1)
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'consumed')
      ).toHaveLength(1)
    } finally {
      h.dispose()
    }
  })

  it('drops the reservation on stop and never attaches it later', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      h.live.stopped = true
      await h.send('send-2', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.recovery.decisions().at(-1)).toMatchObject({
        kind: 'suppressed',
        reason: 'stop_requested'
      })
      h.live.stopped = false
      await h.send('send-3', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
    } finally {
      h.dispose()
    }
  })

  it('drops the reservation when a new instruction opens a new objective', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      h.observer.newObjective()
      h.recovery.newObjective()
      await h.send('send-2', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
    } finally {
      h.dispose()
    }
  })

  it('fails closed while verification is unknown, then consumes once it is known', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      h.live.pending = null
      await h.send('send-2', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.recovery.decisions().at(-1)).toMatchObject({
        kind: 'suppressed',
        reason: 'verification_unavailable'
      })
      h.live.pending = false
      await h.send('send-3', 'continue', true)
      expect(String(h.sent.at(-1)?.message)).toContain('Progress guidance:')
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'consumed')
      ).toHaveLength(1)
    } finally {
      h.dispose()
    }
  })

  it('never consumes on a host without a live guard', async () => {
    const h = await harness('advise', false)
    try {
      await h.stall('displayed')
      await h.send('send-2', 'continue', true)
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.recovery.decisions().at(-1)).toMatchObject({
        kind: 'suppressed',
        reason: 'verification_unavailable'
      })
      expect(h.recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
    } finally {
      h.dispose()
    }
  })

  it('reserves nothing after a reconnect seeded from the journal', async () => {
    const first = setup('advise')
    failBash(first.observer, 'c1', 10)
    failBash(first.observer, 'c2', 20)
    failBash(first.observer, 'c3', 30)
    await first.recovery.atBoundary(idle)
    const second = setup('advise', { priorEvidence: first.said })
    failBash(second.observer, 'c1', 10)
    failBash(second.observer, 'c2', 20)
    failBash(second.observer, 'c3', 30)
    expect(await second.recovery.atBoundary(idle)).toMatchObject({
      reason: 'evidence_unchanged'
    })
    expect(
      await second.recovery.prepareGuidance(
        frame({ type: 'prompt', message: 'continue' }),
        true,
        1_073_741_824
      )
    ).toBeNull()
    expect(second.said).toEqual([])
  })

  it('falls back when the checkpoint surface is absent on this host', async () => {
    const { observer, recovery, said, advance } = setup('recover', { consultAvailable: true })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    const decisions = await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6', 'c7'])
    expect(decisions.at(-1)).toMatchObject({
      kind: 'fallback',
      step: 'restore',
      reason: 'checkpoint_surface_unavailable'
    })
    expect(said.join('\n')).toContain('checkpoint preview is not available')
  })

  it('never lets an arbitrary user instruction inherit previous-scope guidance', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      await h.send('send-2', 'continue')
      expect(h.sent.at(-1)?.message).toBe('continue')
      expect(h.recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
      await h.send('send-3', 'continue', true)
      expect(String(h.sent.at(-1)?.message)).toContain('Progress guidance:')
    } finally {
      h.dispose()
    }
  })

  it('does not consume on a send refused before dispatch', async () => {
    const h = await harness('advise')
    try {
      await h.stall('displayed')
      const sentBefore = h.sent.length
      await h.turns.submit(
        'send-x',
        100,
        { type: 'prompt', message: 'continue' },
        async () => {
          throw new Error('refused')
        },
        true
      )
      expect(h.sent).toHaveLength(sentBefore)
      expect(h.recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
      await h.send('send-2', 'continue', true)
      expect(String(h.sent.at(-1)?.message)).toContain('Progress guidance:')
      expect(
        h.recovery.decisions().filter((decision) => decision.kind === 'consumed')
      ).toHaveLength(1)
    } finally {
      h.dispose()
    }
  })

  it('rechecks a delayed guard read against a concurrent stop', async () => {
    let open = false
    const holder: { observer?: PiRpcProgressObserver; live?: { stopped: boolean } } = {}
    const { observer, recovery, live } = setup('advise', {
      guard: async () => {
        await vi.waitFor(() => expect(open).toBe(true))
        return {
          stopped: holder.live?.stopped ?? false,
          mode: 'advise' as const,
          scope: holder.observer?.objectiveScope() ?? '',
          verificationPending: false
        }
      }
    })
    holder.observer = observer
    holder.live = live
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    open = true
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed' })
    open = false
    const consuming = recovery.prepareGuidance(
      frame({ type: 'prompt', message: 'continue' }),
      true,
      1_073_741_824
    )
    live.stopped = true
    open = true
    expect(await consuming).toBeNull()
    expect(recovery.decisions().at(-1)).toMatchObject({
      kind: 'suppressed',
      reason: 'stop_requested'
    })
    expect(recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
  })

  it('rechecks a delayed guard read against a concurrent new instruction', async () => {
    let open = false
    const holder: { observer?: PiRpcProgressObserver } = {}
    const { observer, recovery } = setup('advise', {
      guard: async () => {
        await vi.waitFor(() => expect(open).toBe(true))
        return {
          stopped: false,
          mode: 'advise' as const,
          scope: holder.observer?.objectiveScope() ?? '',
          verificationPending: false
        }
      }
    })
    holder.observer = observer
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    open = true
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed' })
    open = false
    const consuming = recovery.prepareGuidance(
      frame({ type: 'prompt', message: 'continue' }),
      true,
      1_073_741_824
    )
    observer.newObjective()
    recovery.newObjective()
    open = true
    expect(await consuming).toBeNull()
    expect(recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
    expect(
      await recovery.prepareGuidance(
        frame({ type: 'prompt', message: 'continue' }),
        true,
        1_073_741_824
      )
    ).toBeNull()
  })

  it('keeps simultaneous sends in submission order behind a slow guidance lookup', async () => {
    let open = false
    const holder: { observer?: PiRpcProgressObserver } = {}
    const h = await harness('advise', true, {
      guard: async () => {
        await vi.waitFor(() => expect(open).toBe(true))
        return {
          stopped: false,
          mode: 'advise' as const,
          scope: holder.observer?.objectiveScope() ?? '',
          verificationPending: false
        }
      }
    })
    try {
      holder.observer = h.observer
      open = true
      await h.stall('displayed')
      open = false
      const first = h.turns.submit(
        'send-a',
        100,
        { type: 'prompt', message: 'first' },
        undefined,
        true
      )
      const second = h.turns.submit(
        'send-b',
        100,
        { type: 'prompt', message: 'second' },
        undefined,
        false
      )
      open = true
      await Promise.all([first, second])
      h.turns.receive({ type: 'response', command: 'prompt', success: true })
      h.turns.receive({ type: 'response', command: 'prompt', success: true })
      const messages = h.sent.map((entry) => String(entry.message))
      expect(messages.at(-2)).toContain('Progress guidance:')
      expect(messages.at(-2)).toMatch(/first$/)
      expect(messages.at(-1)).toBe('second')
    } finally {
      h.dispose()
    }
  })

  it('declines oversize guidance without consuming the reservation', async () => {
    const { observer, recovery } = setup('advise')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed' })
    const prompt = frame({ type: 'prompt', message: 'continue' })
    expect(await recovery.prepareGuidance(prompt, true, 1)).toBeNull()
    expect(recovery.decisions().at(-1)).toMatchObject({
      kind: 'suppressed',
      reason: 'guidance_too_large'
    })
    expect(recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
    const prepared = await recovery.prepareGuidance(prompt, true, 1_073_741_824)
    expect(prepared?.text).toContain('Progress guidance:')
    expect(await recovery.prepareGuidance(prompt, true, 1_073_741_824)).toBeNull()
    expect(recovery.decisions().at(-1)).toMatchObject({ reason: 'already_reserved' })
    if (prepared) {
      recovery.releaseGuidance(prepared)
    }
    const reprepared = await recovery.prepareGuidance(prompt, true, 1_073_741_824)
    expect(reprepared?.text).toContain('Progress guidance:')
    if (reprepared) {
      recovery.commitGuidance(reprepared)
    }
    if (prepared) {
      recovery.commitGuidance(prepared)
    }
    expect(recovery.decisions().filter((decision) => decision.kind === 'consumed')).toHaveLength(1)
  })

  it('rechecks a delayed guard read against a concurrent close', async () => {
    let open = false
    const holder: { observer?: PiRpcProgressObserver; live?: { ended: boolean } } = {}
    const { observer, recovery } = setup('advise', {
      guard: async () => {
        await vi.waitFor(() => expect(open).toBe(true))
        return {
          stopped: false,
          mode: 'advise' as const,
          scope: holder.observer?.objectiveScope() ?? '',
          verificationPending: false,
          ended: holder.live?.ended ?? false
        }
      }
    })
    holder.observer = observer
    const endedLive: { ended: boolean } = { ended: false }
    holder.live = endedLive
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    open = true
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed' })
    open = false
    const consuming = recovery.prepareGuidance(
      frame({ type: 'prompt', message: 'continue' }),
      true,
      1_073_741_824
    )
    endedLive.ended = true
    open = true
    expect(await consuming).toBeNull()
    expect(recovery.decisions().at(-1)).toMatchObject({
      kind: 'suppressed',
      reason: 'session_ended'
    })
    expect(recovery.decisions().some((decision) => decision.kind === 'consumed')).toBe(false)
    expect(
      await recovery.prepareGuidance(
        frame({ type: 'prompt', message: 'continue' }),
        true,
        1_073_741_824
      )
    ).toBeNull()
  })
})

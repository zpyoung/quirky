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
  consultThrows?: boolean
  checkpointPreview?: () => Promise<string | null>
  checkpointThrows?: boolean
  priorEvidence?: string[]
  priorThrows?: boolean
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
      : {
          consultAvailable: () => {
            if (offers.consultThrows === true) {
              throw new Error('consult surface down')
            }
            return offers.consultAvailable === true
          }
        }),
    ...(offers.checkpointPreview === undefined
      ? offers.checkpointThrows === true
        ? {
            checkpointPreview: async () => {
              throw new Error('checkpoint store down')
            }
          }
        : {}
      : { checkpointPreview: offers.checkpointPreview }),
    ...(offers.priorThrows === true
      ? {
          priorEvidence: () => {
            throw new Error('journal down')
          }
        }
      : offers.priorEvidence === undefined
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

describe('PiRpcProgressRecovery modes', () => {
  it('keeps plain Observe free of guidance while still announcing the stall', async () => {
    const { observer, recovery, observed, said } = setup('observe')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'observe_mode'
    })
    expect(said).toEqual([])
    expect(observed).toContain(
      'Observation: the same command keeps failing the same way. No action taken.'
    )
  })

  it('shows one guidance note in Advise and never advances on identical evidence', async () => {
    const { observer, recovery, said, advance } = setup('advise')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    const first = await recovery.atBoundary(idle)
    expect(first).toMatchObject({ kind: 'displayed', step: 'advice', reason: 'shown' })
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('Progress guidance:')
    expect(said[0]).toContain('(3 times)')
    expect(said[0]).toMatch(/\[progress-guidance:[0-9a-f]{16}\]/)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'evidence_unchanged'
    })
    advance(61_000)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'evidence_unchanged'
    })
    expect(said).toHaveLength(1)
  })

  it('still advises once when prior journal evidence is unavailable', async () => {
    const { observer, recovery, said } = setup('advise', { priorThrows: true })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed', step: 'advice' })
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'evidence_unchanged'
    })
    expect(said).toHaveLength(1)
  })

  it('audits the per-objective guidance budget and stops at the limit', async () => {
    const observer = new PiRpcProgressObserver('session-budget', {
      workspacePath: '/host/folder'
    })
    const said: string[] = []
    let now = 1_000
    const recovery = new PiRpcProgressRecovery({
      observer,
      mode: 'recover',
      announce: (text) => said.push(text),
      guard: async () => ({
        stopped: false,
        mode: 'recover',
        scope: observer.objectiveScope(),
        verificationPending: false
      }),
      now: () => now,
      cooldownMs: 60_000,
      maxGuidancePerObjective: 1
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed', step: 'advice' })
    failBash(observer, 'c4', 40)
    now += 61_000
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      step: 'alternative',
      reason: 'guidance_limit'
    })
    expect(said).toHaveLength(1)
    expect(recovery.decisions().map(({ kind }) => kind)).toEqual(['displayed', 'suppressed'])
  })

  it('ingests a verified improved delta at the boundary and recovers unverified spend', async () => {
    const observer = new PiRpcProgressObserver('session-checkpoint', {
      workspacePath: '/host/folder',
      unverifiedMs: 60_000
    })
    const said: string[] = []
    let delta: {
      delta: 'improved' | 'unchanged' | 'worse' | 'unknown'
      outcome?: 'improved' | 'unchanged' | 'worse' | 'unknown'
      scope?: {
        verdict: 'in-scope' | 'out-of-scope' | 'unknown'
        reason: string
        changedCount: number
        outsideCount: number
        required: boolean
      }
      reference: string
    } = {
      delta: 'unknown',
      reference: 'rev-1'
    }
    let liveScope = observer.objectiveScope()
    const recovery = new PiRpcProgressRecovery({
      observer,
      mode: 'advise',
      announce: (text) => said.push(text),
      guard: async () => ({
        stopped: false,
        mode: 'advise',
        scope: liveScope,
        verificationPending: false,
        checkpoint: delta
      }),
      now: () => 100_000,
      cooldownMs: 60_000
    })
    failBash(observer, 'c1', 0)
    failBash(observer, 'c2', 61_000)
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'open' })
    ])
    delta = {
      delta: 'improved',
      scope: {
        verdict: 'in-scope',
        reason: 'within-allowed-paths',
        changedCount: 1,
        outsideCount: 0,
        required: true
      },
      reference: 'rev-2'
    }
    liveScope = 'foreign-scope'
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'suppressed' })
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'open' })
    ])
    liveScope = observer.objectiveScope()
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'no_verified_finding'
    })
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'recovered' })
    ])
    expect(said).toEqual([])
  })

  it('still recovers on a verified improvement when no scope was set (pre-scope behavior)', async () => {
    const observer = new PiRpcProgressObserver('session-unscoped', {
      workspacePath: '/host/folder',
      unverifiedMs: 60_000
    })
    const recovery = new PiRpcProgressRecovery({
      observer,
      mode: 'advise',
      announce: () => undefined,
      guard: async () => ({
        stopped: false,
        mode: 'advise' as const,
        scope: observer.objectiveScope(),
        verificationPending: false,
        checkpoint: { delta: 'improved' as const, reference: 'rev-unscoped' }
      }),
      now: () => 100_000,
      cooldownMs: 60_000
    })
    failBash(observer, 'u1', 0)
    failBash(observer, 'u2', 61_000)
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'open' })
    ])
    await recovery.atBoundary(idle)
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'recovered' })
    ])
    expect(recovery.decisions().filter((d) => d.reason.startsWith('scope:'))).toEqual([])
  })

  it('does not recover on an out-of-scope gain, says why once, and clears the note on a new objective', async () => {
    const observed: string[] = []
    const observer = new PiRpcProgressObserver('session-scope', {
      workspacePath: '/host/folder',
      unverifiedMs: 60_000,
      announce: (announced) => observed.push(announced)
    })
    const outOfScope = {
      verdict: 'out-of-scope' as const,
      reason: 'outside-allowed-paths',
      changedCount: 3,
      outsideCount: 1,
      required: true
    }
    const recovery = new PiRpcProgressRecovery({
      observer,
      mode: 'observe',
      announce: () => undefined,
      guard: async () => ({
        stopped: false,
        mode: 'observe' as const,
        scope: observer.objectiveScope(),
        verificationPending: false,
        checkpoint: {
          delta: 'unknown' as const,
          outcome: 'improved' as const,
          scope: outOfScope,
          reference: 'rev-9'
        }
      }),
      now: () => 100_000,
      cooldownMs: 60_000
    })
    failBash(observer, 's1', 0)
    failBash(observer, 's2', 61_000)
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'open' })
    ])
    await recovery.atBoundary(idle)
    expect(observer.findings()).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', status: 'open' })
    ])
    const scopeNotes = () => observed.filter((line) => line.includes('not counted as progress'))
    expect(scopeNotes()).toHaveLength(1)
    expect(scopeNotes()[0]).toContain('outside this objective')
    expect(scopeNotes()[0]).toContain('3 changed file(s) observed, 1 outside the allowed scope')
    expect(scopeNotes()[0]).not.toContain('docs/')
    expect(recovery.decisions()).toContainEqual(
      expect.objectContaining({ kind: 'suppressed', reason: 'scope:outside-allowed-paths' })
    )
    // the same verified reference again does not re-announce
    await recovery.atBoundary(idle)
    expect(scopeNotes()).toHaveLength(1)
    // a new objective clears the stale note, so the same evidence is judged afresh
    recovery.newObjective()
    await recovery.atBoundary(idle)
    expect(scopeNotes()).toHaveLength(2)
  })

  it('discards reserved guidance when observation is revoked', async () => {
    const revoked = setup('advise')
    failBash(revoked.observer, 'c1', 10)
    failBash(revoked.observer, 'c2', 20)
    failBash(revoked.observer, 'c3', 30)
    expect(await revoked.recovery.atBoundary(idle)).toMatchObject({
      kind: 'displayed',
      step: 'advice'
    })
    revoked.recovery.clearPending()
    expect(
      await revoked.recovery.prepareGuidance(frame({ type: 'prompt' }), true, 100_000)
    ).toBeNull()
    const kept = setup('advise')
    failBash(kept.observer, 'c1', 10)
    failBash(kept.observer, 'c2', 20)
    failBash(kept.observer, 'c3', 30)
    await kept.recovery.atBoundary(idle)
    expect(
      await kept.recovery.prepareGuidance(frame({ type: 'prompt' }), true, 100_000)
    ).not.toBeNull()
  })

  it('invalidates reserved guidance when the guidance mode is lost and regained', async () => {
    let mode: PiProgressMode = 'advise'
    const observed = setup(() => mode)
    failBash(observed.observer, 'c1', 10)
    failBash(observed.observer, 'c2', 20)
    failBash(observed.observer, 'c3', 30)
    await observed.recovery.atBoundary(idle)
    observed.recovery.syncMode()
    expect(
      await observed.recovery.prepareGuidance(frame({ type: 'prompt' }), true, 100_000)
    ).not.toBeNull()
    const flipped = setup(() => mode)
    failBash(flipped.observer, 'c1', 10)
    failBash(flipped.observer, 'c2', 20)
    failBash(flipped.observer, 'c3', 30)
    await flipped.recovery.atBoundary(idle)
    mode = 'observe'
    flipped.recovery.syncMode()
    mode = 'advise'
    flipped.recovery.syncMode()
    expect(
      await flipped.recovery.prepareGuidance(frame({ type: 'prompt' }), true, 100_000)
    ).toBeNull()
  })

  it('does not let its own guidance reset the objective window or the ladder', async () => {
    const { observer, recovery, advance } = setup('advise')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    const scope = observer.objectiveScope()
    await recovery.atBoundary(idle)
    expect(observer.objectiveScope()).toBe(scope)
    advance(61_000)
    failBash(observer, 'c4', 40)
    // New evidence in Advise still stops at the one advice rung: the ladder was not reset.
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'advice_already_given'
    })
    expect(observer.objectiveScope()).toBe(scope)
  })

  it('stops advising the moment the mode goes off', async () => {
    let current: PiProgressMode = 'off'
    const { observer, recovery, said } = setup(() => current)
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'mode_off'
    })
    expect(said).toEqual([])
    current = 'advise'
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed' })
    expect(said).toHaveLength(1)
  })

  it('suppresses when there is no verified finding yet', async () => {
    const { observer, recovery } = setup('advise')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'no_verified_finding'
    })
  })
})

describe('PiRpcProgressRecovery suppression', () => {
  it('honors a stop and pending work at the boundary', async () => {
    const { observer, recovery, said } = setup('advise')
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
    expect(said).toEqual([])
  })

  it('suppresses guidance while verification is pending without advancing', async () => {
    const { observer, recovery, said, live } = setup('advise')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    live.pending = true
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'verification_pending'
    })
    expect(said).toEqual([])
    live.pending = false
    // The same evidence still acts at the first rung: pending did not burn it.
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'displayed',
      step: 'advice'
    })
  })

  it('an active correction on a delayed wake suppresses guidance without burning the next rung', async () => {
    const { observer, recovery, said, live, advance } = setup('recover', {
      consultAvailable: true
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'displayed', step: 'advice' })
    advance(61_000)
    failBash(observer, 'c4', 40)
    live.pending = true
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'verification_pending'
    })
    expect(said).toHaveLength(1)
    live.pending = false
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'displayed',
      step: 'alternative'
    })
    expect(said).toHaveLength(2)
  })
  it('suppresses guidance when verification state is unknown', async () => {
    const { observer, recovery, said, live } = setup('advise')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    live.pending = null
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'verification_unavailable'
    })
    expect(said).toEqual([])
    live.pending = false
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'displayed',
      step: 'advice'
    })
  })

  it('waits out the cooldown when evidence changed too soon', async () => {
    const { observer, recovery, said } = setup('recover')
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    await recovery.atBoundary(idle)
    failBash(observer, 'c4', 40)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'cooldown'
    })
    expect(said).toHaveLength(1)
  })
})

describe('PiRpcProgressRecovery bounded offers', () => {
  it('climbs only on new evidence: advice, alternative, consult, fresh context, checkpoint preview', async () => {
    const { observer, recovery, said, advance } = setup('recover', {
      consultAvailable: true,
      checkpointPreview: async () =>
        'candidate 2 would change 3 file(s) and lose the current content of 1 file(s)'
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'displayed',
      step: 'advice'
    })
    advance(61_000)
    // Identical evidence: the ladder must not advance merely because the step changed.
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      step: 'alternative',
      reason: 'evidence_unchanged'
    })
    const rest = await climb(observer, recovery, advance, ['c4', 'c5', 'c6', 'c7'])
    expect(rest.map(({ kind, step }) => [kind, step])).toEqual([
      ['displayed', 'alternative'],
      ['offered', 'consult'],
      ['offered', 'fresh-context'],
      ['preview', 'restore']
    ])
    expect(said.join('\n')).toContain('Change one thing')
    expect(said.join('\n')).toContain('independent consult is available')
    expect(said.join('\n')).toContain('compact this chat context')
    expect(said.join('\n')).toContain('candidate 2 would change 3 file(s)')
    expect(said.join('\n')).toContain('explicit decision')
    expect(said.join('\n')).toContain('nothing was restored')
  })

  it('falls back honestly when the consult surface is not installed', async () => {
    const { observer, recovery, said, advance } = setup('recover', { consultAvailable: false })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    const decisions = await climb(observer, recovery, advance, ['c3', 'c4', 'c5'])
    expect(decisions.at(-1)).toMatchObject({
      kind: 'fallback',
      step: 'consult',
      reason: 'consult_unavailable'
    })
    expect(said.join('\n')).toContain('no consult surface is installed')
  })

  it('falls back to advice when the consult lookup throws', async () => {
    const { observer, recovery, said, advance } = setup('recover', {
      consultAvailable: true,
      consultThrows: true
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    const decisions = await climb(observer, recovery, advance, ['c3', 'c4', 'c5'])
    expect(decisions.at(-1)).toMatchObject({
      kind: 'fallback',
      step: 'consult',
      reason: 'consult_unavailable'
    })
    expect(said.join('\n')).toContain('no consult surface is installed')
  })

  it('falls back honestly when no candidate checkpoint is recorded', async () => {
    const { observer, recovery, said, advance } = setup('recover', {
      consultAvailable: true,
      checkpointPreview: async () => null
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    const decisions = await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6', 'c7'])
    expect(decisions.at(-1)).toMatchObject({
      kind: 'fallback',
      step: 'restore',
      reason: 'no_checkpoint'
    })
    expect(said.join('\n')).toContain('no candidate checkpoint is recorded')
  })

  it('falls back honestly when the checkpoint lookup throws', async () => {
    const { observer, recovery, said, advance } = setup('recover', {
      consultAvailable: true,
      checkpointThrows: true
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    const decisions = await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6', 'c7'])
    expect(decisions.at(-1)).toMatchObject({
      kind: 'fallback',
      step: 'restore',
      reason: 'no_checkpoint'
    })
    expect(said.join('\n')).toContain('no candidate checkpoint is recorded')
  })

  it('refuses overlapping boundaries while one is in flight', async () => {
    let release!: (value: string | null) => void
    let markPreviewStarted!: () => void
    const previewStarted = new Promise<void>((resolve) => {
      markPreviewStarted = resolve
    })
    const { observer, recovery, advance } = setup('recover', {
      consultAvailable: true,
      checkpointPreview: () => {
        const pending = new Promise<string | null>((resolve) => {
          release = resolve
        })
        markPreviewStarted()
        return pending
      }
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6'])
    failBash(observer, 'c7', 70)
    advance(61_000)
    const first = recovery.atBoundary(idle)
    // The first boundary awaits the guard before previewing; wait until the preview has
    // actually started (its deferred is assigned) before competing or releasing it.
    await previewStarted
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'boundary_in_progress'
    })
    release('candidate 2 would change 1 file(s)')
    expect(await first).toMatchObject({ kind: 'preview', step: 'restore' })
  })

  it('does not advance when a stop lands during the checkpoint lookup', async () => {
    let release!: (value: string | null) => void
    let previewCalls = 0
    const { observer, recovery, said, advance, live } = setup('recover', {
      consultAvailable: true,
      checkpointPreview: () => {
        previewCalls += 1
        return previewCalls === 1
          ? new Promise<string | null>((resolve) => {
              release = resolve
            })
          : Promise.resolve('candidate 2 would change 1 file(s)')
      }
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6'])
    failBash(observer, 'c7', 70)
    advance(61_000)
    const first = recovery.atBoundary(idle)
    await vi.waitFor(() => expect(previewCalls).toBe(1))
    live.stopped = true
    release('candidate 2 would change 1 file(s)')
    expect(await first).toMatchObject({
      kind: 'suppressed',
      step: 'restore',
      reason: 'stale_after_lookup'
    })
    expect(said.join('\n')).not.toContain('candidate 2')
    live.stopped = false
    // Stale completion did not advance: the same evidence previews at the same rung.
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'preview', step: 'restore' })
    expect(said.join('\n')).toContain('candidate 2 would change 1 file(s)')
  })

  it('does not advance when a new instruction lands during the checkpoint lookup', async () => {
    let release!: (value: string | null) => void
    let previewCalls = 0
    const { observer, recovery, said, advance } = setup('recover', {
      consultAvailable: true,
      checkpointPreview: () => {
        previewCalls += 1
        return previewCalls === 1
          ? new Promise<string | null>((resolve) => {
              release = resolve
            })
          : Promise.resolve('candidate 2 would change 1 file(s)')
      }
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6'])
    failBash(observer, 'c7', 70)
    advance(61_000)
    const first = recovery.atBoundary(idle)
    await vi.waitFor(() => expect(previewCalls).toBe(1))
    observer.newObjective()
    recovery.newObjective()
    release('candidate 2 would change 1 file(s)')
    expect(await first).toMatchObject({
      kind: 'suppressed',
      step: 'restore',
      reason: 'stale_after_lookup'
    })
    expect(said.join('\n')).not.toContain('candidate 2')
    expect(await recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'no_verified_finding'
    })
  })

  it('does not advance when a stop lands during the final guard read', async () => {
    let release!: (value: string | null) => void
    let previewCalls = 0
    let previewStarted = false
    const holder: {
      observer?: PiRpcProgressObserver
      live?: { stopped: boolean; pending: boolean | null }
    } = {}
    const { observer, recovery, said, advance, live } = setup('recover', {
      consultAvailable: true,
      checkpointPreview: () => {
        previewCalls += 1
        previewStarted = previewCalls === 1
        return previewCalls === 1
          ? new Promise<string | null>((resolve) => {
              release = resolve
            })
          : Promise.resolve('candidate 2 would change 1 file(s)')
      },
      guard: async () => {
        await Promise.resolve()
        if (previewStarted && holder.live) {
          holder.live.stopped = true
        }
        return {
          stopped: holder.live?.stopped ?? false,
          mode: 'recover',
          scope: holder.observer?.objectiveScope() ?? '',
          verificationPending: holder.live?.pending ?? false
        }
      }
    })
    holder.observer = observer
    holder.live = live
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    await climb(observer, recovery, advance, ['c3', 'c4', 'c5', 'c6'])
    failBash(observer, 'c7', 70)
    advance(61_000)
    const first = recovery.atBoundary(idle)
    await vi.waitFor(() => expect(previewCalls).toBe(1))
    release('candidate 2 would change 1 file(s)')
    expect(await first).toMatchObject({
      kind: 'suppressed',
      step: 'restore',
      reason: 'stale_after_lookup'
    })
    expect(said.join('\n')).not.toContain('candidate 2')
    previewStarted = false
    live.stopped = false
    expect(await recovery.atBoundary(idle)).toMatchObject({ kind: 'preview', step: 'restore' })
    expect(said.join('\n')).toContain('candidate 2 would change 1 file(s)')
  })

  it('does not re-act on identical evidence after a reconnect seeded from session evidence', async () => {
    const first = setup('advise')
    failBash(first.observer, 'c1', 10)
    failBash(first.observer, 'c2', 20)
    failBash(first.observer, 'c3', 30)
    await first.recovery.atBoundary(idle)
    expect(first.said).toHaveLength(1)
    const second = setup('advise', { priorEvidence: first.said })
    failBash(second.observer, 'c1', 10)
    failBash(second.observer, 'c2', 20)
    failBash(second.observer, 'c3', 30)
    expect(await second.recovery.atBoundary(idle)).toMatchObject({
      kind: 'suppressed',
      reason: 'evidence_unchanged'
    })
    expect(second.said).toEqual([])
  })

  it('replays the same sanitized sequence to the same findings', () => {
    const first = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    const second = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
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
    'shows guidance at the idle boundary in %s mode without starting a turn',
    async (mode) => {
      const rig = await openProviderTimelineRig({ agent: 'pi', sessionId: 'session-timeline' })
      const said: string[] = []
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
            ended: turns.hasEnded(),
            compacting: turns.isCompacting()
          })
        },
        objectiveChanged: () => recovery?.newObjective()
      })
      recovery = new PiRpcProgressRecovery({
        observer,
        mode,
        announce: (text) => {
          said.push(text)
          lane.apply([
            {
              type: 'item.update',
              item: `progress-guidance:${said.length}`,
              scope: 'conversation',
              body: { kind: 'status', text }
            }
          ])
        }
      })
      try {
        await turns.submit('send-1', 100, { type: 'prompt', message: 'hello' })
        turns.receive({ type: 'response', command: 'prompt', success: true })
        turns.receive({ type: 'agent_start' })
        for (const id of ['c1', 'c2', 'c3']) {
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
            kind: mode === 'observe' ? 'suppressed' : 'displayed'
          })
        )
        lane.flush()
        // Guidance is shown, never sent: the only prompt frame is the person's own.
        expect(send.mock.calls).toHaveLength(1)
        if (mode === 'advise') {
          expect(said.join('\n')).toContain('Progress guidance:')
          // Authentic journal reconstruction: the guidance marker above reached the real
          // session journal as a status item, so a fresh generation seeds its dedupe from
          // the journal itself and does not re-act on the identical evidence.
          await lane.flush()
          const journalTexts: string[] = []
          rig.sink.journalItems()?.visitItems((_itemId, _sequence, body) => {
            if (body.kind === 'status') {
              journalTexts.push(JSON.stringify(body))
            }
          })
          expect(journalTexts.join('\n')).toContain('progress-guidance:')
          const observer2 = new PiRpcProgressObserver('session-1', {
            workspacePath: '/host/folder',
            announce: () => {}
          })
          const said2: string[] = []
          const recovery2 = new PiRpcProgressRecovery({
            observer: observer2,
            mode: 'advise',
            announce: (text) => said2.push(text),
            priorEvidence: () => journalTexts
          })
          failBash(observer2, 'c1', 10)
          failBash(observer2, 'c2', 20)
          failBash(observer2, 'c3', 30)
          expect(await recovery2.atBoundary(idle)).toMatchObject({
            kind: 'suppressed',
            reason: 'evidence_unchanged'
          })
          expect(said2).toEqual([])
        } else {
          expect(said).toEqual([])
        }
      } finally {
        turns.end()
        lane.dispose()
      }
    }
  )
})

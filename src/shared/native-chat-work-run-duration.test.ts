import { describe, expect, it } from 'vitest'
import {
  formatNativeChatStepDuration,
  nativeChatWorkRunDurationMs,
  nativeChatWorkRunStepDurationMs
} from './native-chat-work-run-duration'
import type { NativeChatWorkRunStep } from './native-chat-work-run-steps'

const call = (
  key: string,
  observedAt: number,
  timing?: { startedAt: number; completedAt?: number }
): NativeChatWorkRunStep => ({
  key,
  kind: 'tool',
  name: 'Bash',
  input: {},
  outcome: 'completed',
  observedAt,
  ...(timing ? { timing } : {})
})

describe('nativeChatWorkRunDurationMs', () => {
  it('counts parallel calls once: earliest start to latest end', () => {
    const steps = [
      call('a', 1_000, { startedAt: 1_000, completedAt: 9_000 }),
      call('b', 1_100, { startedAt: 1_100, completedAt: 5_000 })
    ]
    expect(nativeChatWorkRunDurationMs(steps, 60_000)).toBe(8_000)
  })

  it('measures an old journal from its first observation to the recorded boundary', () => {
    expect(nativeChatWorkRunDurationMs([call('a', 1_000), call('b', 4_000)], 73_000)).toBe(72_000)
  })

  it('uses the boundary for the whole run when one call has no end', () => {
    const steps = [call('a', 1_000, { startedAt: 1_000, completedAt: 2_000 }), call('b', 3_000)]
    expect(nativeChatWorkRunDurationMs(steps, 10_000)).toBe(9_000)
  })

  it('shows counts alone when the boundary is missing or reversed', () => {
    const steps = [call('a', 5_000)]
    expect(nativeChatWorkRunDurationMs(steps, undefined)).toBeNull()
    expect(nativeChatWorkRunDurationMs(steps, 4_000)).toBeNull()
    const ended = [call('a', 1_000, { startedAt: 1_000, completedAt: 8_000 }), call('b', 2_000)]
    expect(nativeChatWorkRunDurationMs(ended, 6_000)).toBeNull()
  })

  it('times a thought from its observation to its completion, and not without an end', () => {
    const thought = (completedAt?: number): NativeChatWorkRunStep => ({
      key: 't',
      kind: 'thought',
      running: false,
      observedAt: 1_000,
      ...(completedAt === undefined ? {} : { completedAt })
    })
    expect(nativeChatWorkRunStepDurationMs(thought(7_000))).toBe(6_000)
    expect(nativeChatWorkRunStepDurationMs(thought())).toBeNull()
  })
})

describe('formatNativeChatStepDuration', () => {
  it('shows fractional seconds for short calls', () => {
    expect(formatNativeChatStepDuration(400)).toBe('0.4s')
    expect(formatNativeChatStepDuration(72_000)).toBe('1m 12s')
    expect(formatNativeChatStepDuration(null)).toBeNull()
  })
})

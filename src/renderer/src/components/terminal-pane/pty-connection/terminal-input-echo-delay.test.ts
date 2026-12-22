import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  INPUT_ECHO_DELAY_MAX_ALLOWANCE_MS,
  createTerminalInputEchoDelay,
  noteTerminalInputAwaitingEcho,
  noteTerminalOutputAfterInput,
  terminalInputEchoAllowanceMs,
  type TerminalInputEchoDelay
} from './terminal-input-echo-delay'
import { bindForegroundOutputRefresh } from './foreground-output-refresh'
import { FOREGROUND_THROUGHPUT_IMMEDIATE_CHARS } from './foreground-output-budgets'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('terminal input echo delay', () => {
  it('measures the round trip from the oldest unanswered input', () => {
    const delay = createTerminalInputEchoDelay()
    noteTerminalInputAwaitingEcho(delay, 1000)
    noteTerminalInputAwaitingEcho(delay, 1040)
    noteTerminalOutputAfterInput(delay, 1200)
    expect(terminalInputEchoAllowanceMs(delay)).toBe(200)
  })

  it('stays at zero with no input, so output alone never widens the windows', () => {
    const delay = createTerminalInputEchoDelay()
    noteTerminalOutputAfterInput(delay, 5000)
    expect(terminalInputEchoAllowanceMs(delay)).toBe(0)
  })

  it('takes the recent minimum so one slow frame cannot inflate it', () => {
    const delay = createTerminalInputEchoDelay()
    for (const [input, output] of [
      [0, 210],
      [1000, 1900],
      [2000, 2205]
    ]) {
      noteTerminalInputAwaitingEcho(delay, input)
      noteTerminalOutputAfterInput(delay, output)
    }
    expect(terminalInputEchoAllowanceMs(delay)).toBe(205)
  })

  it('ignores output that cannot be the echo and clamps the allowance', () => {
    const delay = createTerminalInputEchoDelay()
    noteTerminalInputAwaitingEcho(delay, 0)
    noteTerminalOutputAfterInput(delay, 5000)
    expect(terminalInputEchoAllowanceMs(delay)).toBe(0)
    noteTerminalInputAwaitingEcho(delay, 6000)
    noteTerminalOutputAfterInput(delay, 6900)
    expect(terminalInputEchoAllowanceMs(delay)).toBe(INPUT_ECHO_DELAY_MAX_ALLOWANCE_MS)
  })

  it('restarts a pending input that went unanswered past the sample limit', () => {
    const delay = createTerminalInputEchoDelay()
    noteTerminalInputAwaitingEcho(delay, 0)
    noteTerminalInputAwaitingEcho(delay, 3000)
    noteTerminalOutputAfterInput(delay, 3180)
    expect(terminalInputEchoAllowanceMs(delay)).toBe(180)
  })
})

function mockNow(now: { value: number }): void {
  vi.spyOn(performance, 'now').mockImplementation(() => now.value)
}

describe('remote echo keeps typing latency-sensitive', () => {
  const largeRedraw = `\x1b[H${'x'.repeat(FOREGROUND_THROUGHPUT_IMMEDIATE_CHARS + 1)}`

  type RefreshSession = {
    [key: string]: unknown
    lastInteractiveRedrawInputAt: number
    inputEchoDelay: TerminalInputEchoDelay
    isLatencySensitiveForegroundOutput?: (data: string) => boolean
  }

  function createRefreshSession(): RefreshSession {
    const session: RefreshSession = {
      deps: { isActiveRef: { current: true } },
      manager: { getActivePane: () => null },
      foregroundImmediateBudget: { chars: 0, windowStart: 0 },
      lastInteractiveRedrawInputAt: Number.NEGATIVE_INFINITY,
      inputEchoDelay: createTerminalInputEchoDelay()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isLatencySensitiveForegroundOutput reads only the fields above plus its own bindings.
    bindForegroundOutputRefresh(session as never)
    return session
  }

  it('classifies a 200ms-RTT redraw as interactive once the echo delay is known', () => {
    const now = { value: 10_000 }
    mockNow(now)
    const session = createRefreshSession()
    // Local calibration alone: the redraw lands 200ms after input, outside the 150ms window.
    session.lastInteractiveRedrawInputAt = now.value
    now.value += 200
    expect(session.isLatencySensitiveForegroundOutput?.(largeRedraw)).toBe(false)

    noteTerminalInputAwaitingEcho(session.inputEchoDelay, 11_000)
    noteTerminalOutputAfterInput(session.inputEchoDelay, 11_200)
    now.value = 12_000
    session.lastInteractiveRedrawInputAt = now.value
    now.value += 200
    expect(session.isLatencySensitiveForegroundOutput?.(largeRedraw)).toBe(true)
  })
})

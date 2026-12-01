import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_IDLE_FALLBACK_GRACE_MS,
  ClaudeTerminalInterruptTracker
} from './claude-terminal-interrupt'
import type { AgentHookEventPayload } from './agent-hook-listener/listener-event'

function createTracker() {
  let row: AgentHookEventPayload = {
    paneKey: 'pane',
    connectionId: null,
    payload: { agentType: 'claude', state: 'working', prompt: 'task' }
  }
  const interrupt = vi.fn()
  const tracker = new ClaudeTerminalInterruptTracker(() => row, interrupt)
  return {
    tracker,
    interrupt,
    replace: (next: AgentHookEventPayload) => {
      row = next
    },
    row
  }
}

describe('Claude native interruption evidence', () => {
  it.each(['\x1b', '\x1b[27u', '\x1b[27;1u', '\x1b[27;1:1u'])(
    'accepts a plain Escape press encoded as %j',
    (data) => {
      const { tracker, interrupt } = createTracker()
      tracker.observe('pane', { kind: 'title', title: '◐ Task' })
      tracker.observe('pane', { kind: 'input', data })
      tracker.observe('pane', { kind: 'input', data: '\x1b[27;1:2u' })
      tracker.observe('pane', { kind: 'input', data: '\x1b[27;1:3u' })
      tracker.observe('pane', { kind: 'title', title: '✳ Task' })
      expect(interrupt).toHaveBeenCalledOnce()
    }
  )

  it.each(['\x1b[27;2u', '\x1b[27;3u', '\x1b[27;5u', '\x1b[27;1:3u', '\x1b[?1u'])(
    'rejects modified Escape, release-only input and terminal replies: %j',
    (data) => {
      const { tracker, interrupt } = createTracker()
      tracker.observe('pane', { kind: 'title', title: '◐ Task' })
      tracker.observe('pane', { kind: 'input', data })
      tracker.observe('pane', { kind: 'title', title: '✳ Task' })
      expect(interrupt).not.toHaveBeenCalled()
    }
  )

  it('uses native glyphs regardless of title language', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'title', title: '◐ 長いテーブル' }, 100)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'title', title: '✳ 長いテーブル' }, 262)
    expect(interrupt).toHaveBeenCalledOnce()
  })

  it('expires an Escape instead of attributing a later completion to it', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'title', title: '◐ Task' }, 100)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'title', title: '✳ Task' }, 5_201)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('does not use words or a cleared progress indicator as idle evidence', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'title', title: '◐ Task' })
    tracker.observe('pane', { kind: 'input', data: '\x1b' })
    tracker.observe('pane', { kind: 'title', title: 'Claude done' })
    expect(interrupt).not.toHaveBeenCalled()
  })

  it.each([
    { restoredUnconfirmed: true as const },
    { isReplay: true },
    { providerSessionOnly: true },
    { structuredHost: 'owned' as const }
  ])('rejects non-live terminal rows: %j', (flags) => {
    const { tracker, interrupt, replace, row } = createTracker()
    replace({ ...row, ...flags })
    tracker.observe('pane', { kind: 'title', title: '◐ Task' })
    tracker.observe('pane', { kind: 'input', data: '\x1b' })
    tracker.observe('pane', { kind: 'title', title: '✳ Task' })
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('does not reuse a busy title from a previous turn', () => {
    const { tracker, interrupt, replace, row } = createTracker()
    replace({
      ...row,
      payload: { ...row.payload, mainAgent: { state: 'working', stateStartedAt: 100 } }
    })
    tracker.observe('pane', { kind: 'title', title: '◐ Task' }, 100)
    replace({
      ...row,
      payload: { ...row.payload, mainAgent: { state: 'working', stateStartedAt: 200 } }
    })
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'title', title: '✳ Task' }, 262)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it("confirms from Claude's OSC 7501 activity while its titles carry no glyph", () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'working' }, 100)
    tracker.observe('pane', { kind: 'title', title: 'Fix the parser' }, 110)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'title', title: 'Fix the parser' }, 210)
    expect(interrupt).not.toHaveBeenCalled()
    tracker.observe('pane', { kind: 'activity', status: 'idle' }, 300)
    expect(interrupt).toHaveBeenCalledOnce()
  })

  it('accepts the current row when activity went working before the row did', () => {
    const { tracker, interrupt, replace, row } = createTracker()
    replace({ ...row, payload: { ...row.payload, state: 'waiting' } })
    tracker.observe('pane', { kind: 'activity', status: 'working' }, 100)
    replace({ ...row })
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'activity', status: 'idle' }, 300)
    expect(interrupt).toHaveBeenCalledOnce()
  })

  it('does not read a later program idle as the Escape landing', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'working' }, 100)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'activity', status: 'idle' }, 1_701)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('leaves the turn running when activity stays working after Escape', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'working' }, 100)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'activity', status: 'working' }, 250)
    tracker.observe('pane', { kind: 'activity', status: 'idle' }, 300)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('hands back to title glyphs once Claude stops reporting activity', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'idle' }, 50)
    tracker.observe('pane', { kind: 'activity', status: null }, 60)
    tracker.observe('pane', { kind: 'title', title: '◐ Task' }, 100)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    tracker.observe('pane', { kind: 'title', title: '✳ Task' }, 300)
    expect(interrupt).toHaveBeenCalledOnce()
  })
})

// Claude sends no hook on a cancel, so a 7501 idle the turn's Stop never follows is the only
// evidence of a cancel no Escape press explains (Ctrl+C, mobile, `quirky terminal send`).
describe('Claude OSC 7501 idle with no turn boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('infers the interrupt once the grace passes with the row unchanged', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'working' })
    tracker.observe('pane', { kind: 'activity', status: 'idle' })
    vi.advanceTimersByTime(CLAUDE_IDLE_FALLBACK_GRACE_MS - 1)
    expect(interrupt).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(interrupt).toHaveBeenCalledOnce()
  })

  it('leaves a natural end alone when its Stop lands within the grace', () => {
    const { tracker, interrupt, replace, row } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'working' })
    tracker.observe('pane', { kind: 'activity', status: 'idle' })
    replace({ ...row, payload: { ...row.payload, state: 'done' } })
    vi.advanceTimersByTime(CLAUDE_IDLE_FALLBACK_GRACE_MS)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('leaves the turn running when activity goes working again', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'activity', status: 'working' })
    tracker.observe('pane', { kind: 'activity', status: 'idle' })
    tracker.observe('pane', { kind: 'activity', status: 'working' })
    vi.advanceTimersByTime(CLAUDE_IDLE_FALLBACK_GRACE_MS)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('does not arm while child work is running', () => {
    const { tracker, interrupt, replace, row } = createTracker()
    replace({
      ...row,
      payload: {
        ...row.payload,
        mainAgent: { state: 'working', stateStartedAt: 100 },
        subagents: [{ id: 'a1', state: 'working', startedAt: 100 }]
      }
    })
    tracker.observe('pane', { kind: 'activity', status: 'working' })
    tracker.observe('pane', { kind: 'activity', status: 'idle' })
    vi.advanceTimersByTime(CLAUDE_IDLE_FALLBACK_GRACE_MS)
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('never arms from title glyphs', () => {
    const { tracker, interrupt } = createTracker()
    tracker.observe('pane', { kind: 'title', title: '◐ Task' })
    tracker.observe('pane', { kind: 'title', title: '✳ Task' })
    vi.advanceTimersByTime(CLAUDE_IDLE_FALLBACK_GRACE_MS)
    expect(interrupt).not.toHaveBeenCalled()
  })
})

// Under CLAUDE_CODE_DISABLE_TERMINAL_TITLE, Claude 2.1.332 sends neither OSC 7501 nor title glyphs,
// so a pane can show no live activity at all; Claude's transcript then confirms the cancel.
describe('Claude Escape on a pane that reports no live activity', () => {
  function createSilentPaneTracker(confirmed: boolean) {
    const row: AgentHookEventPayload = {
      paneKey: 'pane',
      connectionId: null,
      providerSession: { key: 'session_id', id: 's1', transcriptPath: '/t/s1.jsonl' },
      payload: {
        agentType: 'claude',
        state: 'working',
        prompt: 'task',
        mainAgent: { state: 'working', stateStartedAt: 100 }
      }
    }
    const current = { row }
    const interrupt = vi.fn()
    const confirmFromTranscript = vi.fn(async () => confirmed)
    const tracker = new ClaudeTerminalInterruptTracker(() => current.row, interrupt, {
      confirmFromTranscript
    })
    return { tracker, interrupt, confirmFromTranscript, current, row }
  }

  it('interrupts once the transcript records the cancel', async () => {
    const { tracker, interrupt, confirmFromTranscript } = createSilentPaneTracker(true)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    expect(confirmFromTranscript).toHaveBeenCalledWith('/t/s1.jsonl', 200)
    await vi.waitFor(() => expect(interrupt).toHaveBeenCalledOnce())
  })

  it('leaves the turn running when the transcript records no cancel', async () => {
    const { tracker, interrupt, confirmFromTranscript } = createSilentPaneTracker(false)
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 200)
    await vi.waitFor(() => expect(confirmFromTranscript).toHaveResolved())
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('does not consult the transcript at an idle prompt', () => {
    const { tracker, confirmFromTranscript, current, row } = createSilentPaneTracker(true)
    current.row = {
      ...row,
      payload: { ...row.payload, state: 'done', mainAgent: { state: 'done', stateStartedAt: 300 } }
    }
    tracker.observe('pane', { kind: 'input', data: '\x1b' }, 400)
    expect(confirmFromTranscript).not.toHaveBeenCalled()
  })
})

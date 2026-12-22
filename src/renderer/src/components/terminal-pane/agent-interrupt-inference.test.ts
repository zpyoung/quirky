import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import {
  createAgentInterruptInference,
  type AgentInterruptInference,
  isCtrlCKeyEvent,
  isPlainEscapeKeyEvent
} from './agent-interrupt-inference'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function makeEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'working',
    prompt: 'write tests',
    updatedAt: 1_000,
    stateStartedAt: 900,
    agentType: 'custom-agent',
    paneKey: PANE_KEY,
    terminalTitle: 'Codex',
    stateHistory: [],
    ...overrides
  }
}

function keyEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...overrides
  } as KeyboardEvent
}

describe('agent interrupt inference', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function createRig(overrides: Partial<AgentStatusEntry> = {}, inferInterrupt = vi.fn()) {
    const row: { entry: AgentStatusEntry | undefined } = { entry: makeEntry(overrides) }
    const tracker = createAgentInterruptInference({
      paneKey: PANE_KEY,
      getStatusEntry: () => row.entry,
      inferInterrupt,
      now: () => 1_100
    })
    return { tracker, inferInterrupt, row }
  }

  function requestFor(
    intent: string,
    agentType: AgentStatusEntry['agentType'],
    extra: Record<string, unknown> = {}
  ) {
    return {
      paneKey: PANE_KEY,
      baselineUpdatedAt: 1_000,
      baselineStateStartedAt: 900,
      baselinePrompt: 'write tests',
      baselineAgentType: agentType,
      intent,
      ...extra
    }
  }

  it.each([
    {
      title: 'emits a strict baseline request for ctrl-c from custom-agent after the settle window',
      entry: {},
      intent: 'ctrl-c' as const
    },
    {
      title: 'reports Escape while Claude is waiting on AskUserQuestion',
      entry: { state: 'waiting' as const, agentType: 'claude', toolName: 'AskUserQuestion' },
      intent: 'plain-escape' as const
    },
    {
      title: 'emits when the working row has no agent type',
      entry: { agentType: undefined },
      intent: 'ctrl-c' as const
    },
    {
      title: 'still infers Ctrl+C for OpenCode',
      entry: { agentType: 'opencode' },
      intent: 'ctrl-c' as const
    },
    {
      title: 'still forwards Ctrl+C for claude',
      entry: { agentType: 'claude', toolName: 'Bash' },
      intent: 'ctrl-c' as const
    },
    {
      title: 'still forwards Ctrl+C for omp',
      entry: { agentType: 'omp', toolName: 'Bash' },
      intent: 'ctrl-c' as const
    }
  ])('$title', ({ entry, intent }) => {
    const { tracker, inferInterrupt, row } = createRig(entry)

    tracker.observeInputIntent(intent)
    vi.advanceTimersByTime(499)
    expect(inferInterrupt).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(inferInterrupt).toHaveBeenCalledExactlyOnceWith(requestFor(intent, row.entry?.agentType))
  })

  it.each([
    ['plain-escape', 'gemini'],
    ['ctrl-c', 'gemini']
  ] as const)('emits a strict baseline request for %s from %s immediately', (intent, agentType) => {
    const { tracker, inferInterrupt } = createRig({ agentType })

    tracker.observeInputIntent(intent)

    expect(inferInterrupt).toHaveBeenCalledExactlyOnceWith(requestFor(intent, agentType))
  })

  it.each([
    {
      title: 'does not dismiss a Claude wait from ctrl-c on AskUserQuestion',
      entry: { state: 'waiting' as const, agentType: 'claude', toolName: 'AskUserQuestion' },
      intent: 'ctrl-c' as const
    },
    {
      title: 'does not dismiss a Claude wait from plain-escape on Bash',
      entry: { state: 'waiting' as const, agentType: 'claude', toolName: 'Bash' },
      intent: 'plain-escape' as const
    },
    {
      title: 'does not infer Ctrl+C for codex',
      entry: { agentType: 'codex' },
      intent: 'ctrl-c' as const
    },
    {
      title: 'does not infer Ctrl+C for droid',
      entry: { agentType: 'droid' },
      intent: 'ctrl-c' as const
    },
    {
      title: 'does not emit for non-working states',
      entry: { state: 'waiting' as const, agentType: 'codex' },
      intent: 'plain-escape' as const
    }
  ])('$title', ({ entry, intent }) => {
    const { tracker, inferInterrupt } = createRig(entry)

    tracker.observeInputIntent(intent)
    vi.advanceTimersByTime(500)
    vi.runOnlyPendingTimers()

    expect(inferInterrupt).not.toHaveBeenCalled()
  })

  it.each(['opencode', 'opencode2', 'copilot'] as const)(
    'infers immediately on double Escape for %s',
    (agentType) => {
      const { tracker, inferInterrupt, row } = createRig({ agentType })

      tracker.observeInputIntent('plain-escape', row.entry, 1)
      expect(inferInterrupt).not.toHaveBeenCalled()

      tracker.observeInputIntent('plain-escape', row.entry, 1)

      expect(inferInterrupt).toHaveBeenCalledExactlyOnceWith(
        requestFor('plain-escape', agentType, { inputCount: 2 })
      )
    }
  )

  it('does not count an OpenCode Escape across a new turn', () => {
    const { tracker, inferInterrupt, row } = createRig({ agentType: 'opencode' })

    tracker.observeInputIntent('plain-escape')
    row.entry = makeEntry({ agentType: 'opencode', prompt: 'second task', stateStartedAt: 1_050 })
    tracker.observeInputIntent('plain-escape')
    vi.runOnlyPendingTimers()

    expect(inferInterrupt).not.toHaveBeenCalled()
  })

  it('does not count a opencode Escape after the double-Escape window expires', () => {
    const { tracker, inferInterrupt } = createRig({ agentType: 'opencode' })

    tracker.observeInputIntent('plain-escape')
    vi.advanceTimersByTime(500)
    tracker.observeInputIntent('plain-escape')
    vi.runOnlyPendingTimers()

    expect(inferInterrupt).not.toHaveBeenCalled()
  })

  it('does not emit again for a third OpenCode Escape after the row is already done', () => {
    const inferInterrupt = vi.fn()
    const { tracker, row } = createRig({ agentType: 'opencode' }, inferInterrupt)
    inferInterrupt.mockImplementation((request) => {
      row.entry = makeEntry({
        state: 'done',
        agentType: request.baselineAgentType,
        prompt: request.baselinePrompt,
        updatedAt: 1_500,
        stateStartedAt: 1_500
      })
    })

    tracker.observeInputIntent('plain-escape')
    tracker.observeInputIntent('plain-escape')
    tracker.observeInputIntent('plain-escape')
    vi.runOnlyPendingTimers()

    expect(inferInterrupt).toHaveBeenCalledTimes(1)
  })

  it.each([['claude'], ['codex'], ['omp'], ['pi'], ['prime-agent']] as const)(
    'never asks main to interrupt %s on repeated navigation Escape while working',
    (agentType) => {
      // Why: Escape is ambiguous at the source for these TUIs, so the renderer does not spend a
      // round-trip on it. main re-checks the same rule for requests that never came from here.
      const { tracker, inferInterrupt } = createRig({ agentType, toolName: 'Bash' })

      tracker.observeInputIntent('plain-escape')
      tracker.observeInputIntent('plain-escape')
      vi.advanceTimersByTime(500)
      expect(tracker.flushPending()).toBe(false)

      expect(inferInterrupt).not.toHaveBeenCalled()
    }
  )

  it.each([['claude'], ['omp'], ['pi'], ['prime-agent']] as const)(
    'keeps a pending Ctrl+C for %s when a navigation Escape lands before it settles',
    (agentType) => {
      // Why: Escape is not a retraction. The user asked to interrupt; dismissing an overlay
      // while that request is still settling must not silently cancel it.
      const { tracker, inferInterrupt } = createRig(
        { agentType, toolName: 'Bash' },
        vi.fn().mockReturnValue(true)
      )

      tracker.observeInputIntent('ctrl-c')
      tracker.observeInputIntent('plain-escape')
      vi.advanceTimersByTime(500)

      expect(inferInterrupt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ paneKey: PANE_KEY, intent: 'ctrl-c' })
      )
    }
  )

  it('reports main refusing an inference instead of assuming it applied', () => {
    // Why: an agent with no navigation-Escape rule, so the request actually reaches main.
    const { tracker } = createRig({}, vi.fn().mockReturnValue(false))

    tracker.observeInputIntent('plain-escape')

    expect(tracker.flushPending()).toBe(false)
  })

  it.each([
    {
      title: 'cancels when a newer hook update arrives during the settle window',
      intent: 'plain-escape' as const,
      next: { updatedAt: 1_001 }
    },
    {
      title: 'cancels when a normal done hook arrives during the settle window',
      intent: 'ctrl-c' as const,
      next: { state: 'done' as const, updatedAt: 1_050, stateStartedAt: 1_050 }
    }
  ])('$title', ({ intent, next }) => {
    const { tracker, inferInterrupt, row } = createRig()

    tracker.observeInputIntent(intent)
    row.entry = makeEntry(next)
    vi.advanceTimersByTime(500)

    expect(inferInterrupt).not.toHaveBeenCalled()
  })

  it('emits the captured baseline when the renderer status disappears during the settle window', () => {
    const { tracker, inferInterrupt, row } = createRig({ agentType: 'custom-agent' })

    tracker.observeInputIntent('plain-escape')
    row.entry = undefined
    vi.advanceTimersByTime(500)

    expect(inferInterrupt).toHaveBeenCalledExactlyOnceWith(
      requestFor('plain-escape', 'custom-agent')
    )
  })

  it.each([
    {
      title: 'dispose cancels a pending inference timer',
      act: (tracker: AgentInterruptInference) => {
        tracker.observeInputIntent('ctrl-c')
        tracker.dispose()
      }
    },
    {
      title: 'does not rearm after disposal',
      act: (tracker: AgentInterruptInference) => {
        tracker.dispose()
        tracker.observeInputIntent('plain-escape')
      }
    },
    {
      title: 'does not infer against a status created after the input baseline',
      act: (tracker: AgentInterruptInference) => tracker.observeInputIntent('plain-escape', null)
    }
  ])('$title', ({ act }) => {
    const { tracker, inferInterrupt } = createRig()

    act(tracker)
    vi.advanceTimersByTime(500)

    expect(inferInterrupt).not.toHaveBeenCalled()
  })

  it.each([
    ['an older status', makeEntry()],
    ['an absent status', null]
  ] as const)(
    'does not let a delayed acknowledgment for %s cancel a newer turn after cleanup',
    (_label, olderEntry) => {
      const newer = { prompt: 'newer task', updatedAt: 2_000, stateStartedAt: 1_900 }
      const newerEntry = makeEntry(newer)
      let currentEntry: AgentStatusEntry | undefined = newerEntry
      const inferInterrupt = vi.fn()
      const tracker = createAgentInterruptInference({
        paneKey: PANE_KEY,
        getStatusEntry: () => currentEntry,
        inferInterrupt,
        now: () => 2_100
      })

      tracker.observeInputIntent('plain-escape', newerEntry, 2)
      currentEntry = undefined
      tracker.observeInputIntent('plain-escape', olderEntry, 1)
      vi.advanceTimersByTime(500)

      expect(inferInterrupt).toHaveBeenCalledExactlyOnceWith(
        requestFor('plain-escape', 'custom-agent', {
          baselineUpdatedAt: 2_000,
          baselineStateStartedAt: 1_900,
          baselinePrompt: 'newer task'
        })
      )
    }
  )

  it('requires exact plain Escape and Ctrl+C key events', () => {
    expect(isPlainEscapeKeyEvent(keyEvent({ key: 'Escape' }))).toBe(true)
    expect(isCtrlCKeyEvent(keyEvent({ key: 'c', ctrlKey: true }))).toBe(true)
    expect(isCtrlCKeyEvent(keyEvent({ key: 'C', ctrlKey: true }))).toBe(true)
    for (const event of [
      keyEvent({ key: 'Escape', altKey: true }),
      keyEvent({ key: 'Escape', shiftKey: true }),
      keyEvent({ key: 'Escape', repeat: true }),
      keyEvent({ key: 'c', ctrlKey: true, metaKey: true }),
      keyEvent({ key: 'c', ctrlKey: true, repeat: true })
    ]) {
      expect(isPlainEscapeKeyEvent(event) || isCtrlCKeyEvent(event)).toBe(false)
    }
  })
})

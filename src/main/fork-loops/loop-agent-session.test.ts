import { describe, expect, it, vi } from 'vitest'
import type { PtyLivenessVerdict } from '../../shared/pty-liveness-verdict'
import type { RuntimeTerminalWait } from '../../shared/runtime-terminal-contracts'
import { TUI_IDLE_POLL_INTERVAL_MS } from '../runtime/quirky-runtime-postlude'
import {
  awaitAgentReady,
  holdUntilPaneLive,
  LoopPromptOutcomeUnknownError,
  LoopUserInputDuringSendError,
  observeUntilSettled,
  relaunchLoopAgent,
  resolvePane,
  sendAgentPrompt
} from './loop-agent-session'
import { createInputAttribution } from './input-attribution'
import type { LoopDriverRuntime } from './loop-driver-types'

/** The composer marker never shows unless `runtime` says otherwise. */
function readyArgs(runtime: LoopDriverRuntime, ptyId: string | undefined = 'pty-1') {
  const clock = { now: 0 }
  return {
    clock,
    args: {
      runtime: { waitForFreshWorkerComposer: failingWait('timeout'), ...runtime },
      agent: 'claude' as const,
      handle: 'term-1',
      ...(ptyId ? { ptyId } : {}),
      signal: new AbortController().signal,
      now: () => clock.now,
      pollMs: 1000,
      onBlocked: vi.fn(),
      onUnblocked: vi.fn()
    }
  }
}

function failingWait(message: string, clock?: { now: number }) {
  return vi.fn(async () => {
    if (clock) {
      clock.now += 1000
    }
    throw new Error(message)
  })
}

describe('awaitAgentReady readiness failures', () => {
  it('reports unverifiable, not crashed, when the host is lost and cannot confirm an exit', async () => {
    const verdict: PtyLivenessVerdict = { status: 'unverifiable', reason: 'ssh down' }
    const { args } = readyArgs({
      waitForTerminal: failingWait('connection lost'),
      getPtyLivenessVerdict: () => verdict
    })

    expect(await awaitAgentReady(args)).toBe('unverifiable')
  })

  it('reports crashed when the host positively reports the pty exited', async () => {
    const { args } = readyArgs({
      waitForTerminal: failingWait('connection lost'),
      getPtyLivenessVerdict: () => ({ status: 'exited' })
    })

    expect(await awaitAgentReady(args)).toBe('crashed')
  })

  it('keeps reporting crashed when no liveness verdict is available', async () => {
    const { args } = readyArgs({ waitForTerminal: failingWait('connection lost') })

    expect(await awaitAgentReady(args)).toBe('crashed')
  })

  it('keeps reporting crashed when the pty id is unknown', async () => {
    const { args } = readyArgs(
      {
        waitForTerminal: failingWait('connection lost'),
        getPtyLivenessVerdict: () => ({ status: 'unverifiable', reason: 'ssh down' })
      },
      ''
    )

    expect(await awaitAgentReady(args)).toBe('crashed')
  })

  it('consults liveness once the readiness deadline passes with only timeouts', async () => {
    const clock = { now: 0 }
    const read = vi.fn((): PtyLivenessVerdict => ({
      status: 'unverifiable',
      reason: 'host unreachable'
    }))
    const { args } = readyArgs({
      waitForTerminal: failingWait('timeout', clock),
      getPtyLivenessVerdict: read
    })

    expect(await awaitAgentReady({ ...args, now: () => clock.now })).toBe('unverifiable')
    expect(read).toHaveBeenCalledWith('pty-1')
  })

  const LIVE: PtyLivenessVerdict = { status: 'live', ptyIds: ['pty-1'] }

  it.each([
    ['live', 'agent', 'ready', LIVE],
    ['live', 'unknown', 'ready', LIVE],
    ['live', 'shell', 'crashed', LIVE],
    ['not yet inventoried', 'agent', 'ready', null],
    ['not yet inventoried', 'shell', 'crashed', null],
    ['exited', 'unknown', 'crashed', { status: 'exited' }]
  ] as const)(
    'at the deadline, reads a silent agent whose pty is %s with %s in front as %s',
    async (_pty, foreground, readiness, verdict) => {
      const clock = { now: 0 }
      const { args } = readyArgs({
        waitForTerminal: failingWait('timeout', clock),
        getPtyLivenessVerdict: () => verdict,
        readLaunchedAgentForeground: async () => foreground
      })

      expect(await awaitAgentReady({ ...args, now: () => clock.now })).toBe(readiness)
    }
  )
})

describe('awaitAgentReady waits', () => {
  const waitOf = (answer: Partial<RuntimeTerminalWait>): RuntimeTerminalWait => ({
    handle: 'term-1',
    condition: 'tui-idle',
    satisfied: false,
    status: 'running',
    exitCode: null,
    ...answer
  })

  /** Answers at once while the dialog is up, as the runtime does; throws rather than hang a spin. */
  function openDialog() {
    let calls = 0
    return vi.fn(async () => {
      calls += 1
      if (calls > 1000) {
        throw new Error('spun without yielding')
      }
      return waitOf({ blockedReason: 'agent-trust-workspace' })
    })
  }

  it('lets the user answer an open dialog', async () => {
    const waitForTerminal = openDialog()
    const { args } = readyArgs({ waitForTerminal })
    setTimeout(() => waitForTerminal.mockResolvedValue(waitOf({ satisfied: true })), 10)

    expect(await awaitAgentReady({ ...args, pollMs: 1 })).toBe('ready')
    expect(args.onBlocked).toHaveBeenCalledTimes(1)
    expect(args.onUnblocked).toHaveBeenCalledTimes(1)
  })

  it('takes the composer of a Claude whose title is off as ready', async () => {
    const { args } = readyArgs({
      waitForTerminal: () => new Promise(() => {}),
      waitForFreshWorkerComposer: async () => waitOf({ satisfied: true })
    })

    expect(await awaitAgentReady(args)).toBe('ready')
  })

  it('ends the wait when the agent exits before its composer shows', async () => {
    const { args } = readyArgs({
      waitForTerminal: failingWait('terminal_exited'),
      waitForFreshWorkerComposer: () => new Promise(() => {}),
      getPtyLivenessVerdict: () => ({ status: 'exited' })
    })

    expect(await awaitAgentReady(args)).toBe('crashed')
  })

  it('finds a dialog at the deadline that the composer wait of OpenCode does not report', async () => {
    const { args, clock } = readyArgs({
      waitForTerminal: async () => waitOf({ blockedReason: 'agent-trust-workspace' }),
      waitForFreshWorkerComposer: async (_handle, _agent, timeoutMs) => {
        if (clock.now === 0) {
          clock.now += timeoutMs
          throw new Error('timeout')
        }
        return waitOf({ satisfied: true })
      }
    })

    expect(await awaitAgentReady({ ...args, agent: 'opencode', pollMs: 1 })).toBe('ready')
    expect(args.onBlocked).toHaveBeenCalledTimes(1)
    expect(args.onUnblocked).toHaveBeenCalledTimes(1)
  })

  it('lets a stop end the wait on an open dialog', async () => {
    const { args } = readyArgs({ waitForTerminal: openDialog() })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 10)

    expect(await awaitAgentReady({ ...args, pollMs: 1, signal: controller.signal })).toBe('aborted')
  })

  it('waits long enough for the idle sweep that alone sees some agents at rest', async () => {
    const { args, clock } = readyArgs({
      waitForTerminal: async (_handle, options) => {
        const timeoutMs = options?.timeoutMs ?? 0
        if (timeoutMs <= TUI_IDLE_POLL_INTERVAL_MS) {
          clock.now += timeoutMs
          throw new Error('timeout')
        }
        return waitOf({ satisfied: true })
      }
    })

    expect(await awaitAgentReady(args)).toBe('ready')
  })
})

describe('holdUntilPaneLive', () => {
  it('waits through unverifiable verdicts and returns live', async () => {
    const verdicts: PtyLivenessVerdict[] = [
      { status: 'unverifiable', reason: 'ssh down' },
      { status: 'live', ptyIds: ['pty-1'] }
    ]
    const sleep = vi.fn(async () => undefined)

    const held = await holdUntilPaneLive({
      runtime: { getPtyLivenessVerdict: () => verdicts.shift() ?? null },
      pane: { handle: 'term-1', ptyId: 'pty-1' },
      signal: new AbortController().signal,
      sleep
    })

    expect(held).toBe('live')
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('returns exited on a positive exit and aborted on abort', async () => {
    const pane = { handle: 'term-1', ptyId: 'pty-1' }
    const exited = await holdUntilPaneLive({
      runtime: { getPtyLivenessVerdict: () => ({ status: 'exited' }) },
      pane,
      signal: new AbortController().signal,
      sleep: async () => undefined
    })
    const controller = new AbortController()
    controller.abort()
    const aborted = await holdUntilPaneLive({
      runtime: {},
      pane,
      signal: controller.signal,
      sleep: async () => undefined
    })

    expect(exited).toBe('exited')
    expect(aborted).toBe('aborted')
  })
})

describe('sendAgentPrompt user-input guard', () => {
  const pane = { handle: 'term-1', ptyId: 'pty-1' }

  function sendHarness(userInputSince: (ptyId: string, since: number) => boolean) {
    const noteLoopWrite = vi.fn()
    const writes: string[] = []
    const runtime = {
      sendTerminalAgentPrompt: vi.fn(
        async (
          _handle: string,
          prompt: string,
          options: { beforeWrite?: (ptyId: string) => void | Promise<void> }
        ) => {
          await options.beforeWrite?.('pty-1')
          writes.push(prompt)
          await options.beforeWrite?.('pty-1')
          return {}
        }
      )
    }
    return { noteLoopWrite, writes, runtime, inputAttribution: { noteLoopWrite, userInputSince } }
  }

  it('vetoes the write before any byte when the user typed since the idle check', async () => {
    const h = sendHarness(() => true)

    await expect(
      sendAgentPrompt(h.runtime, h.inputAttribution, pane, 'go', () => 7, 5)
    ).rejects.toBeInstanceOf(LoopUserInputDuringSendError)

    expect(h.writes).toEqual([])
    expect(h.noteLoopWrite).not.toHaveBeenCalled()
  })

  it('writes and notes the window when the user has been silent since the idle check', async () => {
    const since = vi.fn(() => false)
    const h = sendHarness(since)

    await sendAgentPrompt(h.runtime, h.inputAttribution, pane, 'go', () => 7, 5)

    expect(since).toHaveBeenCalledWith('pty-1', 5)
    expect(h.writes).toEqual(['go'])
    expect(h.noteLoopWrite).toHaveBeenCalledWith('pty-1', 7)
  })

  it('does not veto the second beforeWrite once the paste is written', async () => {
    const answers = [false, true]
    const h = sendHarness(() => answers.shift() ?? true)

    await sendAgentPrompt(h.runtime, h.inputAttribution, pane, 'go', () => 7, 5)

    expect(h.writes).toEqual(['go'])
    expect(answers).toEqual([true])
  })
})

describe('sendAgentPrompt failure classification', () => {
  const pane = { handle: 'term-1', ptyId: 'pty-1' }

  async function failedSend(reached: 'nothing' | 'write began' | 'write accepted', code: string) {
    const noteLoopWrite = vi.fn()
    const runtime = {
      sendTerminalAgentPrompt: async (
        _handle: string,
        _prompt: string,
        options: {
          beforeWrite?: (ptyId: string) => void | Promise<void>
          afterWrite?: (ptyId: string) => void | Promise<void>
        }
      ) => {
        if (reached !== 'nothing') {
          await options.beforeWrite?.('pty-1')
        }
        if (reached === 'write accepted') {
          await options.afterWrite?.('pty-1')
          await options.beforeWrite?.('pty-1')
        }
        throw new Error(code)
      }
    }
    const error: unknown = await sendAgentPrompt(
      runtime,
      { noteLoopWrite },
      pane,
      'go',
      () => 7,
      5
    ).catch((caught: unknown) => caught)
    return { error, noted: noteLoopWrite.mock.calls.length }
  }

  it.each([
    ['nothing', 'terminal_handle_stale', false],
    ['write began', 'terminal_not_writable', false],
    ['write began', 'agent_prompt_blocked', false],
    ['write began', 'terminal_handle_stale', true],
    ['write accepted', 'terminal_not_writable', true],
    ['write accepted', 'agent_prompt_blocked', true]
  ] as const)('after %s, %s leaves the outcome unknown: %s', async (reached, code, unknown) => {
    const { error } = await failedSend(reached, code)

    expect(error).toMatchObject({ message: code })
    expect(error instanceof LoopPromptOutcomeUnknownError).toBe(unknown)
  })

  it('keeps the loop write window paired when the runtime reports the accepted paste', async () => {
    // an odd number of notes leaves the window open and swallows the user's typing
    expect((await failedSend('write accepted', 'agent_prompt_blocked')).noted).toBe(2)
  })

  it('sees later typing as the user after a send that failed with the paste written', async () => {
    let clock = 1_000
    let lastInputAt: number | null = null
    const attribution = createInputAttribution(
      { terminalRunFacts: { readLastInputAt: () => lastInputAt } },
      { now: () => clock }
    )
    const runtime = {
      sendTerminalAgentPrompt: async (
        _handle: string,
        _prompt: string,
        options: {
          beforeWrite?: (ptyId: string) => void | Promise<void>
          afterWrite?: (ptyId: string) => void | Promise<void>
        }
      ) => {
        await options.beforeWrite?.('pty-1')
        lastInputAt = clock
        await options.afterWrite?.('pty-1')
        throw new Error('terminal_handle_stale')
      }
    }
    await expect(
      sendAgentPrompt(runtime, attribution, pane, 'go', () => clock, clock)
    ).rejects.toBeInstanceOf(LoopPromptOutcomeUnknownError)

    clock += 30_000
    lastInputAt = clock

    expect(attribution.userInputSince('pty-1', clock)).toBe(true)
  })
})

describe('observeUntilSettled hold callbacks', () => {
  it('brackets an unreachable host with hold start and end and then keeps observing', async () => {
    const events: string[] = []
    const observeIteration = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'unverifiable' })
      .mockResolvedValueOnce({ kind: 'settled', settledAt: 1 })

    const settlement = await observeUntilSettled({
      runtime: { getPtyLivenessVerdict: () => ({ status: 'live', ptyIds: ['pty-1'] }) },
      observer: { observeIteration },
      pane: { handle: 'term-1', ptyId: 'pty-1' },
      paneKey: () => 'pane',
      sentAt: 0,
      signal: new AbortController().signal,
      sleep: async () => undefined,
      onNeedsYou: vi.fn(),
      onResumed: vi.fn(),
      onPhase: (phase) => events.push(`phase:${phase}`),
      onHoldStart: () => events.push('hold-start'),
      onHoldEnd: () => events.push('hold-end')
    })

    expect(settlement.kind).toBe('settled')
    expect(events).toEqual(['hold-start', 'hold-end', 'phase:working'])
  })

  it('ends the hold even when the pane is found exited', async () => {
    const events: string[] = []

    const settlement = await observeUntilSettled({
      runtime: { getPtyLivenessVerdict: () => ({ status: 'exited' }) },
      observer: { observeIteration: vi.fn().mockResolvedValue({ kind: 'unverifiable' }) },
      pane: { handle: 'term-1', ptyId: 'pty-1' },
      paneKey: () => 'pane',
      sentAt: 0,
      signal: new AbortController().signal,
      sleep: async () => undefined,
      onNeedsYou: vi.fn(),
      onResumed: vi.fn(),
      onPhase: vi.fn(),
      onHoldStart: () => events.push('hold-start'),
      onHoldEnd: () => events.push('hold-end')
    })

    expect(settlement.kind).toBe('crashed')
    expect(events).toEqual(['hold-start', 'hold-end'])
  })
})

/** A runtime shaped like the real one: the handle-to-pty lookup answers only for headless ptys. */
function rendererTabRuntime(panes: Record<string, { ptyId: string; connected: boolean }>) {
  const handleFor = (paneKey: string): string | null => (panes[paneKey] ? `term:${paneKey}` : null)
  return {
    getTerminalHandleForPaneKey: handleFor,
    getTerminalPtyIdForHandle: () => null,
    resolveTerminalPane: (paneKey: string) => {
      const pane = panes[paneKey]
      const handle = handleFor(paneKey)
      if (!pane || !handle) {
        throw new Error('terminal_not_found')
      }
      const [tabId = '', leafId = ''] = paneKey.split(':')
      return { handle, tabId, leafId, ptyId: pane.ptyId, connected: pane.connected }
    },
    launchAgentTerminal: vi.fn(async () => ({
      handle: 'term:tab-2:leaf-2',
      tabId: 'tab-2',
      paneKey: 'tab-2:leaf-2',
      ptyId: 'pty-2',
      worktreeId: 'wt-1',
      title: 'Fix tests'
    })),
    closeTerminalTab: vi.fn(async (handle: string) => ({
      handle,
      tabId: 'tab-1',
      closeMode: 'tab' as const,
      ptyKilled: true
    }))
  } satisfies LoopDriverRuntime
}

const RELAUNCH_LOOP = {
  worktreeId: 'wt-1',
  detached: false,
  agent: 'claude' as const,
  name: 'Fix tests',
  launchOverrides: null,
  paneKey: 'tab-1:leaf-1'
}

describe('resolvePane on renderer tabs', () => {
  it('finds a live renderer tab pane the handle lookup cannot answer for', () => {
    const runtime = rendererTabRuntime({ 'tab-1:leaf-1': { ptyId: 'pty-1', connected: true } })

    expect(resolvePane(runtime, 'tab-1:leaf-1')).toEqual({
      handle: 'term:tab-1:leaf-1',
      ptyId: 'pty-1'
    })
  })

  it('treats a pane whose process ended, or that is gone, as no pane', () => {
    const runtime = rendererTabRuntime({ 'tab-1:leaf-1': { ptyId: 'pty-1', connected: false } })

    expect(resolvePane(runtime, 'tab-1:leaf-1')).toBeNull()
    expect(resolvePane(runtime, 'tab-9:leaf-9')).toBeNull()
  })
})

describe('relaunchLoopAgent tab cleanup', () => {
  it('closes the previous live tab after the new one launches', async () => {
    const runtime = rendererTabRuntime({ 'tab-1:leaf-1': { ptyId: 'pty-1', connected: true } })
    const previous = resolvePane(runtime, 'tab-1:leaf-1')

    const launched = await relaunchLoopAgent(runtime, RELAUNCH_LOOP, previous)

    expect(launched.paneKey).toBe('tab-2:leaf-2')
    expect(runtime.closeTerminalTab).toHaveBeenCalledWith('term:tab-1:leaf-1')
  })

  it('closes the tab of the last pane when its agent already exited', async () => {
    const runtime = rendererTabRuntime({ 'tab-1:leaf-1': { ptyId: 'pty-1', connected: false } })

    await relaunchLoopAgent(runtime, RELAUNCH_LOOP, resolvePane(runtime, 'tab-1:leaf-1'))

    expect(runtime.closeTerminalTab).toHaveBeenCalledWith('term:tab-1:leaf-1')
  })

  it('closes nothing when the last tab is already gone', async () => {
    const runtime = rendererTabRuntime({})

    await relaunchLoopAgent(runtime, RELAUNCH_LOOP, null)

    expect(runtime.closeTerminalTab).not.toHaveBeenCalled()
  })
})

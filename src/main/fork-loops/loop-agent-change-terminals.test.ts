import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyLivenessVerdict } from '../../shared/pty-liveness-verdict'
import { createAgentChangeTerminals } from './loop-agent-change-terminals'
import type { LoopDriverRuntime } from './loop-driver-types'
import { closeHarnessDatabases, createHarness, type Harness } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

const OLD = { tabId: 'tab-0', paneKey: 'tab-0:leaf-0', ptyId: 'pty-0' }

function terminalsOf(h: Harness, runtime: LoopDriverRuntime = h.runtime) {
  return createAgentChangeTerminals({
    ...h.deps,
    runtime,
    now: () => h.state.clock,
    watch: () => ({
      onBlocked: vi.fn(),
      onUnblocked: vi.fn(),
      onPhase: vi.fn(),
      onHoldStart: vi.fn(),
      onHoldEnd: vi.fn()
    })
  })
}

describe('starting an agent beside the old one', () => {
  it.each([false, true])('leaves the old tab open (background loop: %s)', async (detached) => {
    const h = createHarness({ loop: { detached } })
    const launchOverrides = { model: 'gpt-5.5-codex', optionValues: { permissionMode: 'ask' } }
    const loop = { ...h.row(), agent: 'codex' as const, launchOverrides }
    const pane = await terminalsOf(h).launch(loop)

    expect(pane).toMatchObject({ ptyId: 'pty-1' })
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
    if (detached) {
      expect(h.runtime.createTerminal).toHaveBeenCalledWith(
        'id:wt-1',
        expect.objectContaining({ startupAgent: 'codex', launchPreferences: launchOverrides })
      )
    } else {
      expect(h.runtime.launchAgentTerminal).toHaveBeenCalledWith(
        'id:wt-1',
        expect.objectContaining({ agent: 'codex', prompt: '', launchOverrides })
      )
    }
    expect(await terminalsOf(h).awaitReady(loop, pane, new AbortController().signal)).toBe('ready')
  })
})

describe('ending an agent', () => {
  const pinned = async (handle: string) => ({
    handle,
    tabId: 'tab',
    closeMode: 'tab' as const,
    ptyKilled: false
  })

  it('counts only what the host saw', async () => {
    const h = createHarness({})
    const { stop } = terminalsOf(h)
    h.runtime.closeTerminalTab.mockImplementation(pinned)
    expect(await stop(OLD)).toBe('running')

    h.runtime.getPtyLivenessVerdict.mockReturnValue({ status: 'unverifiable', reason: 'x' })
    expect(await stop(OLD)).toBe('unknown')
  })

  it('closes its tab, and needs no close once the process has ended', async () => {
    const h = createHarness({})
    const { stop } = terminalsOf(h)
    expect(await stop(OLD)).toBe('gone')
    expect(h.runtime.closeTerminalTab).toHaveBeenCalledTimes(1)

    h.runtime.getPtyLivenessVerdict.mockReturnValue({ status: 'exited' })
    expect(await stop(OLD)).toBe('gone')
    expect(h.runtime.closeTerminalTab).toHaveBeenCalledTimes(1)
  })

  it('never closes a terminal that took over the pane of an agent', async () => {
    const h = createHarness({})
    await terminalsOf(h).stop({ ...OLD, ptyId: 'pty-before-restart' })
    await terminalsOf(h).closeUnused({ ...OLD, ptyId: 'pty-before-restart' })
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
  })
})

describe('closing a new agent that is not needed', () => {
  it('closes one nobody has used', async () => {
    const h = createHarness({})
    expect(await terminalsOf(h).closeUnused(OLD)).toBe(true)
    expect(h.runtime.closeTerminalTab).toHaveBeenCalledWith('term-0')
  })

  it('leaves it open once someone has typed in it', async () => {
    const h = createHarness({})
    h.userInputSince.mockReturnValue(true)
    expect(await terminalsOf(h).closeUnused(OLD)).toBe(false)
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
  })
  it('leaves it open when someone gave it a task before a restart', async () => {
    const h = createHarness({})
    const row = { paneKey: OLD.paneKey, state: 'done' as const, prompt: 'explain the parser' }
    const runtime = { ...h.runtime, getAgentStatusRowsForPane: () => [row] }
    expect(await terminalsOf(h, runtime).closeUnused(OLD)).toBe(false)
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()

    // an agent that only started reports itself too, without a prompt
    const started = { ...runtime, getAgentStatusRowsForPane: () => [{ ...row, prompt: '' }] }
    expect(await terminalsOf(h, started).closeUnused(OLD)).toBe(true)
  })

  it.each<[PtyLivenessVerdict, boolean]>([
    [{ status: 'live', ptyIds: ['pty-0'] }, false],
    [{ status: 'exited' }, true]
  ])('says what became of one it can no longer reach: %o', async (verdict, isClosed) => {
    const h = createHarness({})
    h.runtime.getTerminalHandleForPaneKey = () => null
    h.runtime.getPtyLivenessVerdict.mockReturnValue(verdict)
    expect(await terminalsOf(h).closeUnused(OLD)).toBe(isClosed)
  })
})

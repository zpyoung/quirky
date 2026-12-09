import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeferred } from './pty-connection-test-async'
import { installIpcPtyWindow, restorePtySpecWindow } from './pty-transport-test-harness'
import { pasteTextIntoTerminalPane } from './terminal-pane-paste-dispatch'

describe('pasteTextIntoTerminalPane into a starting terminal', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
    installIpcPtyWindow(originalWindow, {})
  })

  afterEach(() => {
    vi.useRealTimers()
    restorePtySpecWindow(originalWindow)
  })

  async function pasteBeforeConnect(text: string) {
    const spawn = createDeferred<{ id: string }>()
    vi.mocked(window.api.pty.spawn).mockReturnValue(spawn.promise)
    const written = new Map<string, string>()
    const recordWrite = (id: string, data: string): void => {
      written.set(id, (written.get(id) ?? '') + data)
    }
    vi.mocked(window.api.pty.write).mockImplementation(recordWrite)
    vi.mocked(window.api.pty.writeAccepted).mockImplementation(async (id, data) => {
      recordWrite(id, data)
      return true
    })
    const { createIpcPtyTransport } = await import('./pty-transport')
    const transport = createIpcPtyTransport({ bufferInputUntilConnect: true })
    const connecting = transport.connect({ url: '', callbacks: {} })
    const sendInput = (data: string): void => {
      transport.sendInput(data, 'driving')
    }
    const terminal = {
      modes: { bracketedPasteMode: false },
      options: {},
      paste: sendInput,
      input: sendInput
    }

    sendInput('echo ')
    const result = await pasteTextIntoTerminalPane({
      pane: { id: 1, leafId: 'leaf-1', terminal },
      text,
      source: 'keyboard',
      ptyId: null,
      runtime: { kind: 'local', platform: 'darwin', runtimeKey: 'local:darwin' },
      transport,
      inputKind: 'driving',
      isTargetCurrent: () => true,
      canContinue: () => true
    })
    sendInput('\r')
    await vi.runAllTimersAsync()
    expect(written.size).toBe(0)

    spawn.resolve({ id: 'pty-1' })
    await connecting
    await vi.runAllTimersAsync()
    return { status: result.status, written: [...written] }
  }

  it('holds a paste between keystrokes until the PTY binds and delivers it once in order', async () => {
    await expect(pasteBeforeConnect('retained paste')).resolves.toEqual({
      status: 'pasted',
      written: [['pty-1', 'echo retained paste\r']]
    })
  })

  it('refuses a paste too large for one held entry before writing any of it', async () => {
    await expect(pasteBeforeConnect('x'.repeat(70_000))).resolves.toEqual({
      status: 'rejected',
      written: [['pty-1', 'echo \r']]
    })
  })
})

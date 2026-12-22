import { bindPtyConnectionTestMocks } from './pty-connection-mocks.spec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushAsyncTicks } from './pty-connection-test-async'
import { sendTerminalInputThroughPane } from './pty-connection-test-dom'
import {
  createMockTransport,
  createPane,
  createManager,
  type ConnectCallbacks,
  type MockTransport
} from './pty-connection-test-pane-fixtures'
import { buildPaneConnectionDeps } from './pty-connection-test-deps'
import { createInitialStoreState } from './pty-connection-test-store-fixtures'
import type { StoreState } from './pty-connection-test-store-state'
import {
  installTerminalTestGlobals,
  restoreTerminalTestGlobals
} from './pty-connection-test-environment'

export function registerPtyConnectionForegroundWritePathTests(): void {
  let mockStoreState: StoreState
  let transportFactoryQueue: MockTransport[] = []
  let createdTransportOptions: Record<string, unknown>[] = []
  let storeSubscribers: ((state: StoreState) => void)[] = []

  function createDeps(overrides: Record<string, unknown> = {}) {
    return buildPaneConnectionDeps(() => mockStoreState, overrides)
  }

  describe('connectPanePty', () => {
    beforeEach(async () => {
      vi.resetModules()
      vi.clearAllMocks()
      transportFactoryQueue = []
      createdTransportOptions = []
      storeSubscribers = []
      mockStoreState = createInitialStoreState(() => mockStoreState)
      bindPtyConnectionTestMocks({
        getState: () => mockStoreState,
        getTransportQueue: () => transportFactoryQueue,
        getTransportOptions: () => createdTransportOptions,
        getStoreSubscribers: () => storeSubscribers,
        setStoreSubscribers: (subscribers) => {
          storeSubscribers = subscribers
        }
      })
      await installTerminalTestGlobals()
    })

    afterEach(async () => {
      await restoreTerminalTestGlobals()
    })

    it('queues visible bulk output off the synchronous xterm write path', async () => {
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      const capturedDataCallback: { current: ((data: string) => void) | null } = { current: null }
      transport.connect.mockImplementation(
        async ({ callbacks }: { callbacks: ConnectCallbacks }) => {
          capturedDataCallback.current = callbacks.onData ?? null
          return 'pty-1'
        }
      )
      transportFactoryQueue.push(transport)

      connectPanePty(pane as never, createManager(1) as never, createDeps() as never)
      await flushAsyncTicks()
      expect(capturedDataCallback.current).not.toBeNull()

      vi.useFakeTimers()
      capturedDataCallback.current?.('x'.repeat(16 * 1024))

      expect(pane.terminal.write).not.toHaveBeenCalled()
      vi.advanceTimersByTime(0)
      expect(pane.terminal.write).toHaveBeenCalledWith('x'.repeat(16 * 1024), expect.any(Function))
    })

    it('keeps ANSI redraws after terminal input on the immediate xterm write path', async () => {
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      const capturedDataCallback: { current: ((data: string) => void) | null } = { current: null }
      transport.connect.mockImplementation(
        async ({ callbacks }: { callbacks: ConnectCallbacks }) => {
          capturedDataCallback.current = callbacks.onData ?? null
          return 'pty-1'
        }
      )
      transportFactoryQueue.push(transport)

      connectPanePty(pane as never, createManager(1) as never, createDeps() as never)
      await flushAsyncTicks()
      const onDataMock = pane.terminal.onData as unknown as {
        mock: { calls: [[(data: string) => void] | []] }
      }
      const terminalInputHandler = onDataMock.mock.calls[0]?.[0]
      expect(terminalInputHandler).toBeTypeOf('function')
      terminalInputHandler?.('a')

      const redraw = `\x1b[2J\x1b[H${'codex composer redraw '.repeat(200)}`
      capturedDataCallback.current?.(redraw)

      expect(pane.terminal.write).toHaveBeenCalledWith(redraw, expect.any(Function))
    })

    it('keeps large ANSI redraws after terminal input on the immediate xterm write path', async () => {
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      const capturedDataCallback: { current: ((data: string) => void) | null } = { current: null }
      transport.connect.mockImplementation(
        async ({ callbacks }: { callbacks: ConnectCallbacks }) => {
          capturedDataCallback.current = callbacks.onData ?? null
          return 'pty-1'
        }
      )
      transportFactoryQueue.push(transport)

      connectPanePty(pane as never, createManager(1) as never, createDeps() as never)
      await flushAsyncTicks()
      const onDataMock = pane.terminal.onData as unknown as {
        mock: { calls: [[(data: string) => void] | []] }
      }
      const terminalInputHandler = onDataMock.mock.calls[0]?.[0]
      expect(terminalInputHandler).toBeTypeOf('function')
      terminalInputHandler?.('a')

      const redraw = `\x1b[2J\x1b[H${'codex large composer redraw '.repeat(1_200)}`
      expect(redraw.length).toBeGreaterThan(16 * 1024)
      expect(redraw.length).toBeLessThan(128 * 1024)
      capturedDataCallback.current?.(redraw)

      expect(pane.terminal.write).toHaveBeenCalledWith(redraw, expect.any(Function))
    })

    it('routes terminal input through deferPtyInput so the host can withhold it', async () => {
      // Regression: inlining forwardPtyInput into onData dropped this hop, silently disabling link-click mouse suppression.
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      transportFactoryQueue.push(transport)
      const deferPtyInput = vi.fn()

      connectPanePty(
        pane as never,
        createManager(1) as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The dependency fixture provides the input-forwarding hooks exercised by this test.
        createDeps({ deferPtyInput }) as never
      )
      await flushAsyncTicks()
      sendTerminalInputThroughPane(pane, 'a')

      expect(deferPtyInput).toHaveBeenCalledWith(1, 'a', expect.any(Function))
      expect(transport.sendInput).not.toHaveBeenCalled()

      const forward = deferPtyInput.mock.calls[0]?.[2] as (data: string) => void
      forward('a')
      expect(transport.sendInput).toHaveBeenCalledWith('a', 'query-reply')
    })

    it('forwards terminal input directly when the host supplies no deferPtyInput', async () => {
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      transportFactoryQueue.push(transport)

      connectPanePty(pane as never, createManager(1) as never, createDeps() as never)
      await flushAsyncTicks()
      sendTerminalInputThroughPane(pane, 'a')

      expect(transport.sendInput).toHaveBeenCalledWith('a', 'query-reply')
    })

    it('keeps large ANSI redraws after captured shortcut input on the immediate path', async () => {
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      const capturedDataCallback: { current: ((data: string) => void) | null } = { current: null }
      transport.connect.mockImplementation(
        async ({ callbacks }: { callbacks: ConnectCallbacks }) => {
          capturedDataCallback.current = callbacks.onData ?? null
          return 'pty-1'
        }
      )
      transportFactoryQueue.push(transport)

      const binding = connectPanePty(
        pane as never,
        createManager(1) as never,
        createDeps() as never
      ) as unknown as { markShortcutTerminalInputSent: () => void }
      await flushAsyncTicks()
      binding.markShortcutTerminalInputSent()

      const redraw = `\x1b[2J\x1b[H${'pi composer redraw '.repeat(200)}`
      expect(redraw.length).toBeGreaterThan(2_048)
      capturedDataCallback.current?.(redraw)

      expect(pane.terminal.write).toHaveBeenCalledWith(redraw, expect.any(Function))
    })

    it('does not let OpenTUI-style small ANSI redraw bursts monopolize foreground writes', async () => {
      const { connectPanePty } = await import('./pty-connection')
      const pane = createPane(1)
      const transport = createMockTransport('pty-1')
      const capturedDataCallback: { current: ((data: string) => void) | null } = { current: null }
      transport.connect.mockImplementation(
        async ({ callbacks }: { callbacks: ConnectCallbacks }) => {
          capturedDataCallback.current = callbacks.onData ?? null
          return 'pty-1'
        }
      )
      transportFactoryQueue.push(transport)

      connectPanePty(pane as never, createManager(1) as never, createDeps() as never)
      await flushAsyncTicks()
      expect(capturedDataCallback.current).not.toBeNull()

      vi.useFakeTimers()

      const frames = Array.from({ length: 270 }, (_, index) =>
        [
          '\x1b[?2026h',
          '\x1b[?25l',
          `\x1b[2;3H\x1b[38;2;255;138;0m${index % 2 === 0 ? '#' : '*'}${'*'.repeat(7)}\x1b[0m`,
          `\x1b[2;12H\x1b[38;2;255;138;0mOpenTUI synthetic active TUI redraw ${index}\x1b[0m`,
          `\x1b[4;6H\x1b[38;2;231;237;247m${'#'.repeat(36)} ${'opentui'.repeat(48)}\x1b[0m`
        ].join('')
      )
      expect(frames.every((frame) => frame.length <= 2048 && frame.includes('\x1b['))).toBe(true)
      expect(frames.join('').length).toBeGreaterThan(128 * 1024)

      for (const frame of frames) {
        capturedDataCallback.current?.(frame)
      }

      expect(pane.terminal.write.mock.calls.length).toBeLessThan(frames.length)
      vi.advanceTimersByTime(0)
      expect(pane.terminal.write.mock.calls.length).toBeGreaterThan(0)
    })
  })
}

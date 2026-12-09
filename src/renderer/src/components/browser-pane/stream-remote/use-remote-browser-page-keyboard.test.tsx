// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_TEXT_INSERT_CHUNK_BYTES } from '../../../../../shared/browser-text-insertion-chunks'
import { createHarness } from './remote-browser-stream-lifecycle-test-harness'
import { useRemoteBrowserPageInputQueue } from './use-remote-browser-page-input'
import { useRemoteBrowserPageKeyboard } from './use-remote-browser-page-keyboard'
import { RemoteBrowserKeyboardProxy } from './remote-browser-keyboard-proxy'

const callRuntimeRpc = vi.hoisted(() => vi.fn(async () => ({})))
const keyboardPlatform = vi.hoisted<{ current: 'linux' | 'darwin' }>(() => ({ current: 'linux' }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc }))
vi.mock('@/hooks/useShortcutLabel', () => ({ getShortcutPlatform: () => keyboardPlatform.current }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ keybindings: { 'browser.annotateElement': ['Alt+K'] } }) }
}))

const { lifecycle } = createHarness()
lifecycle.tokens.setRemotePage('page-a')

function StreamedFrame({
  pickerAvailable = false
}: {
  pickerAvailable?: boolean
}): React.JSX.Element {
  const { enqueueRemoteInput } = useRemoteBrowserPageInputQueue()
  const { handleRemoteScreenshotKeyDown, handleRemoteScreenshotPaste, handleRemoteTextInput } =
    useRemoteBrowserPageKeyboard({
      pickerAvailable,
      runtimeTarget: () => ({ kind: 'environment', environmentId: 'environment-a' }),
      lifecycle,
      runtimeWorktree: 'worktree-a',
      enqueueRemoteInput,
      createRemoteOperationToken: (remotePageId) => ({
        tabId: 'tab-a',
        environmentId: 'environment-a',
        remotePageId: remotePageId ?? null,
        generation: 1
      }),
      isCurrentRemoteOperationToken: () => true,
      closeMissingRemotePage: vi.fn(),
      scheduleRemoteTabInfoRefresh: vi.fn(),
      setPaneNotice: vi.fn(),
      readSelectAfterKey: vi.fn(async () => {})
    })
  return (
    <RemoteBrowserKeyboardProxy
      data-testid="frame"
      onKeyDown={handleRemoteScreenshotKeyDown}
      onPaste={handleRemoteScreenshotPaste}
      onInput={handleRemoteTextInput}
      onCompositionEnd={handleRemoteTextInput}
    />
  )
}

function sentInput(): unknown[][] {
  return callRuntimeRpc.mock.calls.map((call) => call.slice(1, 3))
}

afterEach(() => {
  cleanup()
  callRuntimeRpc.mockClear()
  keyboardPlatform.current = 'linux'
})

describe('streamed browser page keyboard input', () => {
  it('sends committed IME and Option text without sending their precursor keys', async () => {
    keyboardPlatform.current = 'darwin'
    render(<StreamedFrame />)
    const proxy = screen.getByTestId('frame')

    expect(fireEvent.keyDown(proxy, { key: 'Dead', altKey: true })).toBe(true)
    fireEvent.compositionStart(proxy)
    fireEvent.input(proxy, { target: { value: 'ni' }, isComposing: true })
    expect(fireEvent.keyDown(proxy, { key: 'Enter', isComposing: true })).toBe(true)
    fireEvent.compositionEnd(proxy, { target: { value: '你' }, data: '你' })
    expect(fireEvent.keyDown(proxy, { key: 'ø', altKey: true })).toBe(true)
    fireEvent.input(proxy, { target: { value: 'ø' } })

    const params = { worktree: 'worktree-a', page: 'page-a' }
    await waitFor(() =>
      expect(sentInput()).toEqual([
        ['browser.keyboardInsertText', { ...params, text: '你' }],
        ['browser.keyboardInsertText', { ...params, text: 'ø' }]
      ])
    )
  })

  it('inserts the local clipboard on paste, in order with surrounding typing', async () => {
    render(<StreamedFrame />)
    const frame = screen.getByTestId('frame')

    fireEvent.keyDown(frame, { key: 'a' })
    // Default stays allowed so the browser fires the paste event with our clipboard.
    expect(fireEvent.keyDown(frame, { key: 'v', ctrlKey: true })).toBe(true)
    fireEvent.paste(frame, { clipboardData: { getData: () => 'XYZ' } })
    fireEvent.keyDown(frame, { key: 'b' })

    await waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(3))
    expect(sentInput()).toEqual([
      ['browser.keypress', { worktree: 'worktree-a', page: 'page-a', key: 'a' }],
      ['browser.keyboardInsertText', { worktree: 'worktree-a', page: 'page-a', text: 'XYZ' }],
      ['browser.keypress', { worktree: 'worktree-a', page: 'page-a', key: 'b' }]
    ])
  })

  it('leaves the remapped annotation shortcut to the pane only when its picker is available', async () => {
    const { rerender } = render(<StreamedFrame pickerAvailable />)
    const shortcut = { key: 'k', code: 'KeyK', altKey: true }

    expect(fireEvent.keyDown(screen.getByTestId('frame'), shortcut)).toBe(true)
    rerender(<StreamedFrame />)
    expect(fireEvent.keyDown(screen.getByTestId('frame'), shortcut)).toBe(false)

    await waitFor(() =>
      expect(sentInput()).toEqual([
        ['browser.keypress', { worktree: 'worktree-a', page: 'page-a', key: 'Alt+k' }]
      ])
    )
  })

  it('splits a large paste so no request exceeds the runtime socket frame', async () => {
    render(<StreamedFrame />)
    const text = 'x'.repeat(BROWSER_TEXT_INSERT_CHUNK_BYTES + 1)

    fireEvent.paste(screen.getByTestId('frame'), { clipboardData: { getData: () => text } })

    await waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(2))
    const params = { worktree: 'worktree-a', page: 'page-a' }
    expect(sentInput()).toEqual([
      ['browser.keyboardInsertText', { ...params, text: text.slice(0, -1) }],
      ['browser.keyboardInsertText', { ...params, text: 'x' }]
    ])
  })

  it('copies and cuts to the local clipboard, deleting only after the write', async () => {
    const order: string[] = []
    const ui = {
      writeClipboardText: async (text: string) => {
        order.push(`write ${text}`)
      },
      writeTerminalClipboardText: async (text: string) => {
        order.push(`verified write ${text}`)
      }
    }
    Object.defineProperty(window, 'api', { configurable: true, value: { ui } })
    const evalResult = (text: string, cutPending: boolean) => async () => {
      order.push(cutPending ? 'eval cut' : 'eval copy')
      return { result: JSON.stringify({ text, cutPending }) }
    }
    callRuntimeRpc
      .mockImplementationOnce(evalResult('copied', false))
      .mockImplementationOnce(evalResult('', false))
      .mockImplementationOnce(evalResult('cut text', true))
      .mockImplementationOnce(async () => {
        order.push('eval delete')
        return {}
      })
    render(<StreamedFrame />)
    const frame = screen.getByTestId('frame')

    // A cancelled keydown keeps the chord from reaching the host page.
    expect(fireEvent.keyDown(frame, { key: 'c', code: 'KeyC', ctrlKey: true })).toBe(false)
    fireEvent.keyDown(frame, { key: 'c', code: 'KeyC', ctrlKey: true })
    fireEvent.keyDown(frame, { key: 'x', code: 'KeyX', ctrlKey: true })

    await waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(4))
    expect(sentInput().every(([method]) => method === 'browser.eval')).toBe(true)
    // The empty second copy must not clear what the first one wrote.
    expect(order).toEqual([
      'eval copy',
      'write copied',
      'eval copy',
      'eval cut',
      'verified write cut text',
      'eval delete'
    ])
  })

  it('pastes the just-copied text when paste is pressed before the copy finishes', async () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ui: { writeClipboardText: vi.fn(async () => {}) } }
    })
    callRuntimeRpc
      .mockResolvedValueOnce({ result: JSON.stringify({ text: 'NEW', cutPending: false }) })
      .mockResolvedValueOnce({ result: JSON.stringify({ text: '', cutPending: false }) })
    render(<StreamedFrame />)
    const frame = screen.getByTestId('frame')

    // The second copy has nothing selected, so NEW is still what the clipboard holds.
    fireEvent.keyDown(frame, { key: 'c', code: 'KeyC', ctrlKey: true })
    fireEvent.keyDown(frame, { key: 'c', code: 'KeyC', ctrlKey: true })
    fireEvent.paste(frame, { clipboardData: { getData: () => 'OLD' } })

    await waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(3))
    expect(sentInput()[2]).toEqual([
      'browser.keyboardInsertText',
      { worktree: 'worktree-a', page: 'page-a', text: 'NEW' }
    ])
  })
})

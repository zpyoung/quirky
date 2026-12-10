/**
 * When a tap's `browser.mouseClick` fails, the pane replays it as move/down/up. That is only safe
 * when the host definitely did not run the click: a timed-out one is still queued there, and
 * replaying it lands a second tap on whatever the first one opened.
 */
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { useMobileBrowserCommands } from './use-mobile-browser-commands'
import { useMobileBrowserRequest } from './use-mobile-browser-request'

const sent: string[] = []
const accepted: RpcResponse = { id: 'reply', ok: true, result: {} }
let clickFailure: Error | null
let clickReply: RpcResponse

const sendRequest: RpcClient['sendRequest'] = async (method) => {
  sent.push(method)
  if (method !== 'browser.mouseClick') {
    return accepted
  }
  if (clickFailure) {
    throw clickFailure
  }
  return clickReply
}

type Commands = ReturnType<typeof useMobileBrowserCommands>

function mountCommands(
  options: { supportsFileChooserNotice?: boolean; onToast?: (message: string) => void } = {}
): Commands {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this harness exercises only unary requests on the client.
  const client = { sendRequest } as RpcClient
  const held: { commands: Commands | null } = { commands: null }
  function Screen(): null {
    const { pageParams, sendBrowserRequest } = useMobileBrowserRequest({
      busyRef: { current: false },
      client,
      pageId: 'page-1',
      setBusy: () => {},
      setError: () => {},
      worktreeId: 'wt-1'
    })
    held.commands = useMobileBrowserCommands({
      client,
      frameMetadataRef: { current: null },
      keyboardValue: '',
      layoutRef: { current: null },
      onToast: options.onToast ?? (() => {}),
      pageParams,
      pointerModifiers: [],
      sendBrowserRequest,
      supportsFileChooserNotice: options.supportsFileChooserNotice,
      isInputBlocked: () => false,
      setDialog: () => {},
      setError: () => {},
      setKeyboardValue: () => {},
      setPointerModifiers: () => {},
      zoomRef: { current: { scale: 1, offsetX: 0, offsetY: 0 } }
    })
    return null
  }
  act(() => {
    create(createElement(Screen))
  })
  if (!held.commands) {
    throw new Error('nothing mounted')
  }
  return held.commands
}

describe('tap fallback', () => {
  beforeEach(() => {
    sent.length = 0
    clickFailure = null
    clickReply = accepted
  })

  it('does not replay a click whose delivery is unknown', async () => {
    clickFailure = markRpcDeliveryUnknown(new Error('Request timed out: browser.mouseClick'))
    const commands = mountCommands()

    await act(async () => {
      await commands.sendPointerClick({ x: 10, y: 20 }, 'left')
    })

    expect(sent).toEqual(['browser.mouseClick'])
  })

  // The external-Chromium provider answers a delivered click with agent-browser's `data`, which can be null.
  it('does not replay a click the host answered, whatever the answer', async () => {
    clickReply = { id: 'reply', ok: true, result: null }
    const commands = mountCommands()

    await act(async () => {
      await commands.sendPointerClick({ x: 10, y: 20 }, 'right')
    })

    expect(sent).toEqual(['browser.mouseClick'])
  })

  it('tells the viewer the host refused a native picker without replaying the click', async () => {
    const message = 'This phone cannot answer the browser file picker.'
    clickReply = {
      id: 'reply',
      ok: false,
      error: { code: 'browser_file_chooser_opened', message }
    }
    const onToast = vi.fn()
    const commands = mountCommands({ supportsFileChooserNotice: true, onToast })

    await act(async () => {
      await commands.sendPointerClick({ x: 10, y: 20 }, 'left')
    })

    expect(onToast).toHaveBeenCalledWith(message, 3000)
    expect(sent).toEqual(['browser.mouseClick'])
  })

  it('replays a click the host refused as move, down and up', async () => {
    clickReply = {
      id: 'reply',
      ok: false,
      error: { code: 'method_not_found', message: 'Unknown method: browser.mouseClick' }
    }
    const commands = mountCommands()

    await act(async () => {
      await commands.sendPointerClick({ x: 10, y: 20 }, 'left')
    })

    expect(sent).toEqual([
      'browser.mouseClick',
      'browser.mouseMove',
      'browser.mouseDown',
      'browser.mouseUp'
    ])
  })
})

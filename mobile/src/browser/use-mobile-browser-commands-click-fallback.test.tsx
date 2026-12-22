// Replaying a failed click is safe only when the host definitely did not run it.
import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { useMobileBrowserCommands } from './use-mobile-browser-commands'
import { useMobileBrowserRequest } from './use-mobile-browser-request'

const sent: string[] = []
const accepted: RpcResponse = rpcOk({})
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
  mountTree(createElement(Screen))
  if (!held.commands) {
    throw new Error('nothing mounted')
  }
  return held.commands
}

async function tap(button: 'left' | 'right', options?: Parameters<typeof mountCommands>[0]) {
  const commands = mountCommands(options)
  await act(async () => {
    await commands.sendPointerClick({ x: 10, y: 20 }, button)
  })
}

describe('tap fallback', () => {
  beforeEach(() => {
    sent.length = 0
    clickFailure = null
    clickReply = accepted
  })

  it('does not replay a click whose delivery is unknown', async () => {
    clickFailure = markRpcDeliveryUnknown(new Error('Request timed out: browser.mouseClick'))
    await tap('left')
    expect(sent).toEqual(['browser.mouseClick'])
  })

  // The external-Chromium provider answers a delivered click with `data`, which can be null.
  it('does not replay a click the host answered, whatever the answer', async () => {
    clickReply = rpcOk(null)
    await tap('right')
    expect(sent).toEqual(['browser.mouseClick'])
  })

  it('tells the viewer the host refused a native picker without replaying the click', async () => {
    const message = 'This phone cannot answer the browser file picker.'
    clickReply = rpcFail(message, 'browser_file_chooser_opened')
    const onToast = vi.fn()
    await tap('left', { supportsFileChooserNotice: true, onToast })
    expect(onToast).toHaveBeenCalledWith(message, 3000)
    expect(sent).toEqual(['browser.mouseClick'])
  })

  it('replays a click the host refused as move, down and up', async () => {
    clickReply = rpcFail('Unknown method: browser.mouseClick', 'method_not_found')
    await tap('left')
    expect(sent).toEqual([
      'browser.mouseClick',
      'browser.mouseMove',
      'browser.mouseDown',
      'browser.mouseUp'
    ])
  })
})

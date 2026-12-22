import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import type { MobileFilePreviewRouteState } from './mobile-file-preview-route'
import { MobileFilePreviewScreen } from './MobileFilePreviewScreen'

const connection = vi.hoisted((): { client: RpcClient | null } => ({ client: null }))
vi.mock('../transport/host-client-hooks', () => ({
  useForceReconnect: () => null,
  useHostClient: () => ({ client: connection.client, state: 'connected', clientId: null })
}))
vi.mock('../navigation/route-handoff', () => ({
  useRouteHandoff: () => ({ back() {}, canGoBack: () => false, push() {} })
}))
vi.mock('../components/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('./MobileFileBlame', () => ({ MobileFileBlame: () => null }))
vi.mock('./MobileFileMediaPreview', () => ({ MobileFileMediaPreview: () => null }))
vi.mock('./MobileFileMarkdownPreview', () => ({
  MobileFileMarkdownPreview: 'MobileFileMarkdownPreview'
}))
vi.mock('./MobileFilePreviewSourceText', () => ({
  MobileFilePreviewSourceText: 'MobileFilePreviewSourceText'
}))

function content(text: string): RpcResponse {
  return rpcOk({ content: text, truncated: false, byteLength: text.length })
}
const expired = rpcFail('terminal_file_grant_expired', 'terminal_file_grant_expired')
const regranted = (absolutePath: string): RpcResponse =>
  rpcOk({
    exists: true,
    isDirectory: false,
    openTarget: { kind: 'absolute-file', absolutePath, grantId: 'new-grant' }
  })
function route(path: string, terminalArtifact = false): MobileFilePreviewRouteState {
  return {
    ok: true,
    params: {
      hostId: 'host',
      worktreeId: 'folder:/repo',
      ...(terminalArtifact
        ? {
            source: 'terminalArtifact',
            absolutePath: path,
            grantId: 'old-grant',
            terminal: 'pty',
            pathText: path
          }
        : { relativePath: path })
    }
  }
}

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  renderer = null
  connection.client = null
})

/** A preview whose every request stays pending until the test answers it by index. */
function mount() {
  const reads: ReturnType<typeof deferredPromise<RpcResponse>>[] = []
  const client = rpcTestClient(() => {
    const reply = deferredPromise<RpcResponse>()
    reads.push(reply)
    return reply.promise
  })
  connection.client = client
  return {
    sent: client.sendRequest,
    async open(next: MobileFilePreviewRouteState) {
      const element = createElement(MobileFilePreviewScreen, { route: next })
      if (renderer) {
        await act(async () => renderer?.update(element))
      } else {
        renderer = await mountTreeAsync(element)
      }
    },
    answer: (index: number, reply: RpcResponse) => act(async () => reads[index]!.resolve(reply)),
    fail: (index: number, error: Error) => act(async () => reads[index]!.reject(error)),
    currentText() {
      if (!renderer) {
        throw new Error('Preview did not mount')
      }
      return renderer.root.find((node) => String(node.type) === 'MobileFilePreviewSourceText').props
        .content
    }
  }
}

describe('file preview read ownership', () => {
  it('keeps the replacement file when a departed file read rejects later', async () => {
    const preview = mount()
    await preview.open(route('old.txt'))
    await preview.open(route('new.txt'))
    expect(preview.sent.mock.calls.map(([, params]) => params)).toEqual([
      { worktree: 'id:folder:/repo', relativePath: 'old.txt' },
      { worktree: 'id:folder:/repo', relativePath: 'new.txt' }
    ])
    await preview.answer(1, content('New file contents'))
    expect(preview.currentText()).toBe('New file contents')
    await preview.fail(0, new Error('Old file disconnected'))
    expect(JSON.stringify(renderer?.toJSON())).not.toContain(
      'Unable to reach the desktop filesystem'
    )
    expect(preview.currentText()).toBe('New file contents')
  })

  it('does not replace the current source when an old terminal grant refresh finishes', async () => {
    const preview = mount()
    await preview.open(route('/tmp/old.txt', true))
    await preview.answer(0, expired)
    expect(preview.sent.mock.calls[1]![0]).toBe('files.resolveTerminalPath')
    await preview.open(route('new.txt'))
    await preview.answer(2, content('New file contents'))
    await preview.answer(1, regranted('/tmp/old.txt'))
    expect(preview.sent).toHaveBeenCalledTimes(3)
    expect(preview.currentText()).toBe('New file contents')
    expect(JSON.stringify(renderer?.toJSON())).not.toContain('Unable to load preview')
  })

  it('does not request a grant for a source retired before its refusal arrives', async () => {
    const preview = mount()
    await preview.open(route('/tmp/old.txt', true))
    await preview.open(route('new.txt'))
    await preview.answer(1, content('New file contents'))
    await preview.answer(0, expired)
    expect(preview.sent).toHaveBeenCalledTimes(2)
    expect(preview.currentText()).toBe('New file contents')
  })

  it('still recovers a current terminal artifact grant and exposes its editable content', async () => {
    const preview = mount()
    await preview.open(route('/tmp/current.txt', true))
    await preview.answer(0, expired)
    await preview.answer(1, regranted('/tmp/current.txt'))
    expect(preview.sent).toHaveBeenCalledTimes(3)
    expect(preview.sent.mock.calls[2]![1]).toMatchObject({
      absolutePath: '/tmp/current.txt',
      grantId: 'new-grant'
    })
    await preview.answer(2, content('Recovered editable contents'))
    const input = renderer?.root.findByProps({ accessibilityLabel: 'current.txt editor' })
    expect(input?.props.value).toBe('Recovered editable contents')
  })
})

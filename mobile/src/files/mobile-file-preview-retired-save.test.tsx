import { createElement, useState, type ReactNode } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { MobileFilePreviewScreen } from './MobileFilePreviewScreen'
import type { MobileFilePreviewRouteState } from './mobile-file-preview-route'

const transport = vi.hoisted(() => ({
  sendRequest: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
  leave: () => {},
  refuseBack: false
}))
vi.mock('../navigation/route-handoff', () => ({
  useRouteHandoff: () => ({ back: () => transport.leave() })
}))
vi.mock('../transport/use-workspace-client', () => ({
  useWorkspaceClient: () => ({ client: transport, state: 'connected' })
}))
vi.mock('../transport/host-client-hooks', () => ({
  useForceReconnect: () => null,
  useHostClient: () => ({ client: transport, state: 'connected', clientId: 'client' })
}))
vi.mock('../components/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? children : null
}))
vi.mock('./MobileFileMediaPreview', () => ({ MobileFileMediaPreview: () => null }))
vi.mock('./MobileFileMarkdownPreview', () => ({ MobileFileMarkdownPreview: () => null }))
vi.mock('./MobileFilePreviewSourceText', () => ({ MobileFilePreviewSourceText: () => null }))

const route = {
  ok: true,
  params: {
    hostId: 'host',
    worktreeId: 'folder:/project',
    source: 'terminalArtifact',
    absolutePath: '/project/draft.txt',
    terminal: 'pty',
    pathText: './draft.txt',
    grantId: 'grant'
  }
} as const

function text(content: string) {
  return rpcOk({ content, truncated: false, byteLength: content.length })
}
const regranted = rpcOk({
  exists: true,
  isDirectory: false,
  openTarget: { kind: 'absolute-file', absolutePath: '/project/draft.txt', grantId: 'fresh' }
})
const staleGrant = rpcFail('terminal_file_grant_stale', 'terminal_file_grant_stale')

/** The desktop: a read answers by its ordinal, a write and a grant refresh are accepted. */
function desktop(replies: {
  read?: (ordinal: number) => unknown
  write?: unknown
  regrant?: unknown
}) {
  let reads = 0
  transport.sendRequest.mockImplementation(async (method) => {
    if (method === 'files.readTerminalArtifact') {
      return replies.read?.(++reads) ?? text('Original')
    }
    if (method === 'files.resolveTerminalPath') {
      return replies.regrant ?? regranted
    }
    return replies.write ?? rpcOk({ ok: true })
  })
}
const sent = () => transport.sendRequest.mock.calls.map(([method]) => method)
const READ = 'files.readTerminalArtifact'

let renderer: ReactTestRenderer
function Session({ target = route }: { target?: MobileFilePreviewRouteState }) {
  const [open, setOpen] = useState(true)
  transport.leave = () => {
    if (!transport.refuseBack) {
      setOpen(false)
    }
  }
  return open ? createElement(MobileFilePreviewScreen, { route: target }) : null
}
function hosts(node: ReactTestInstance, type: string) {
  return node.findAll((candidate) => String(candidate.type) === type)
}
function labeled(label: string) {
  return hosts(renderer.root, 'Pressable').find((node) => node.props.accessibilityLabel === label)!
}
const inputs = () => hosts(renderer.root, 'TextInput')
const type = (draft: string) => act(() => inputs()[0].props.onChangeText(draft))
const pressBack = () => act(() => labeled('Back to files').props.onPress())
async function pressDiscard() {
  pressBack()
  const button = hosts(renderer.root, 'Pressable').find((node) =>
    hosts(node, 'Text').some((label) => label.props.children === 'Discard')
  )
  expect(button).toBeDefined()
  await act(async () => button?.props.onPress())
}
async function discard() {
  await pressDiscard()
  expect(inputs()).toHaveLength(0)
}
async function editAndSave() {
  renderer = await mountTreeAsync(createElement(Session))
  type('Discarded draft')
  act(() => labeled('Save terminal artifact').props.onPress())
}
beforeEach(() => {
  transport.sendRequest.mockReset()
  transport.refuseBack = false
})

describe('file saves after the preview document is discarded', () => {
  /** The read before a write stays pending until the test answers it. */
  function pendingVerification() {
    const verification = deferredPromise<unknown>()
    desktop({ read: (ordinal) => (ordinal === 1 ? undefined : verification.promise) })
    return () => act(async () => verification.resolve(text('Original')))
  }

  it('does not start a write after its pending base verification returns', async () => {
    const verify = pendingVerification()
    await editAndSave()
    expect(sent()).toEqual([READ, READ])
    await discard()
    await verify()
    expect(sent()).toEqual([READ, READ])
  })

  it('does not write a departed document after the route opens a different file', async () => {
    const verification = deferredPromise<unknown>()
    desktop({
      read: (ordinal) =>
        ordinal === 2 ? verification.promise : text(ordinal === 1 ? 'Original' : 'New file')
    })
    await editAndSave()
    const target = { ...route, params: { ...route.params, absolutePath: '/project/new.txt' } }
    await act(async () => renderer.update(createElement(Session, { target })))
    await act(async () => verification.resolve(text('Original')))
    expect(inputs()[0].props.value).toBe('New file')
    expect(sent()).toEqual([READ, READ, READ])
  })

  it('does not continue verification after an in-flight grant refresh returns to a discarded document', async () => {
    const grant = deferredPromise<unknown>()
    desktop({
      read: (ordinal) => (ordinal === 1 ? undefined : staleGrant),
      regrant: grant.promise
    })
    await editAndSave()
    await act(async () => {})
    expect(sent().at(-1)).toBe('files.resolveTerminalPath')
    await discard()
    await act(async () => grant.resolve(regranted))
    expect(sent()).toEqual([READ, READ, 'files.resolveTerminalPath'])
  })

  it('lets an already-issued write settle without starting a recovery write', async () => {
    const write = deferredPromise<unknown>()
    desktop({ write: write.promise })
    await editAndSave()
    await act(async () => {})
    expect(sent()).toContain('files.writeTerminalArtifact')
    await discard()
    await act(async () => write.resolve(staleGrant))
    expect(sent()).toEqual([READ, READ, 'files.writeTerminalArtifact'])
  })

  it('saves an active document and keeps a newer edit dirty', async () => {
    const write = deferredPromise<unknown>()
    desktop({ write: write.promise })
    await editAndSave()
    await act(async () => {})
    type('Newer draft')
    await act(async () => write.resolve(rpcOk({ ok: true })))
    expect(inputs()[0].props.value).toBe('Newer draft')
    expect(labeled('Save terminal artifact').props.disabled).toBe(false)
    expect(sent()).toEqual([READ, READ, 'files.writeTerminalArtifact'])
  })

  it('warns that Discard during a save cancels it and drops the newer edit', async () => {
    const verify = pendingVerification()
    await editAndSave()
    type('Newer draft')
    pressBack()
    expect(hosts(renderer.root, 'Text').map((node) => node.props.children)).toContain(
      'The save in progress may not finish. Unsaved edits will be lost.'
    )
    await discard()
    await verify()
    expect(sent()).toEqual([READ, READ])
  })

  it('keeps the started save when navigation back is refused', async () => {
    const verify = pendingVerification()
    transport.refuseBack = true
    await editAndSave()
    type('Newer draft')
    await pressDiscard()
    expect(labeled('Save terminal artifact').props.disabled).toBe(true)
    await verify()
    expect(transport.sendRequest.mock.calls.at(-1)).toEqual([
      'files.writeTerminalArtifact',
      expect.objectContaining({ content: 'Discarded draft' })
    ])
    expect(inputs()[0].props.value).toBe('Newer draft')
    expect(labeled('Save terminal artifact').props.disabled).toBe(false)
  })
})

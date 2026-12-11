import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  BrowserExtensionPackage,
  BrowserExtensionReply
} from '../../shared/browser-extensions'
import { BrowserExtensionProfile } from '../browser/extensions/browser-extension-profile'
import { registerBrowserExtensionHandlers } from './browser-extension-ipc'

const mocks = vi.hoisted(() => {
  type Invoke = (event: unknown, input: unknown) => Promise<BrowserExtensionReply>
  const state: {
    root: string
    handler?: Invoke
    profile?: BrowserExtensionProfile
    download?: BrowserExtensionPackage
  } = { root: '' }
  return { state }
})
vi.mock('electron', () => ({
  ipcMain: {
    handle: (_channel: string, handler: typeof mocks.state.handler) => {
      mocks.state.handler = handler
    },
    removeHandler: () => {
      mocks.state.handler = undefined
    }
  }
}))
vi.mock('./browser-renderer-trust', () => ({
  isTrustedBrowserMainFrame: (event: { sender: TestRenderer; senderFrame: object | null }) =>
    event.senderFrame === event.sender.mainFrame
}))
vi.mock('../browser/extensions/browser-extension-sessions', () => ({
  browserExtensionProfileForId: () => mocks.state.profile
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => mocks.state.root
}))
vi.mock('../browser/extensions/package/web-store-package', () => ({
  prepareWebStoreExtension: async () => mocks.state.download
}))

const id = 'abcdefghijklmnopabcdefghijklmnop'
const original = { name: 'Fixture', version: '1.0', permissions: ['storage'], hostPermissions: [] }
const update = {
  ...original,
  version: '1.1',
  permissions: ['storage', 'webRequest'],
  optionalPermissions: ['cookies'],
  optionalHostPermissions: ['<all_urls>']
}

type TestRenderer = EventEmitter & { mainFrame: object }

function renderer(): TestRenderer {
  return Object.assign(new EventEmitter(), { mainFrame: {} })
}

async function invoke(sender: TestRenderer, request: unknown): Promise<BrowserExtensionReply> {
  if (!mocks.state.handler) {
    throw new Error('Extension IPC was not registered')
  }
  return mocks.state.handler({ sender, senderFrame: sender.mainFrame }, request)
}

beforeEach(async () => {
  mocks.state.root = await mkdtemp(join(tmpdir(), 'quirky-extension-ipc-test-'))
  const profile = new BrowserExtensionProfile(
    join(mocks.state.root, 'profile'),
    () => true,
    () => {
      throw new Error('There are no active browser guests in this test')
    }
  )
  const initial = join(mocks.state.root, 'initial')
  await mkdir(initial)
  await profile.install(id, initial, original)
  mocks.state.profile = profile
  mocks.state.download = update
  registerBrowserExtensionHandlers()
})
afterEach(async () => {
  await rm(mocks.state.root, { recursive: true, force: true })
})

it('shows access from the staged update and requires the requesting renderer to approve it', async () => {
  const sender = renderer()
  const reply = await invoke(sender, { kind: 'prepareUpdate', profileId: 'default', id })
  if (!reply.ok || !('approval' in reply)) {
    throw new Error('No update approval')
  }
  expect(reply.approval).toMatchObject({
    ...update,
    previousVersion: '1.0',
    addedAccess: {
      permissions: ['webRequest'],
      optionalPermissions: ['cookies'],
      optionalHostPermissions: ['<all_urls>']
    }
  })
  expect(await invoke(renderer(), { kind: 'approveInstall', token: reply.approval.token })).toEqual(
    { ok: false }
  )
  expect(await mocks.state.profile?.list()).toMatchObject([{ version: '1.0' }])
  await invoke(sender, { kind: 'approveInstall', token: reply.approval.token })
  expect(await mocks.state.profile?.list()).toMatchObject([
    { version: '1.1', optionalPermissions: ['cookies'] }
  ])
  expect(await invoke(sender, { kind: 'approveInstall', token: reply.approval.token })).toEqual({
    ok: false
  })
})

it('discards cancelled updates and never reviews an older package', async () => {
  const sender = renderer()
  const stage = join(mocks.state.root, 'Browser Extensions', 'staging')
  const reply = await invoke(sender, { kind: 'prepareUpdate', profileId: 'default', id })
  if (!reply.ok || !('approval' in reply)) {
    throw new Error('No update approval')
  }
  await invoke(sender, { kind: 'cancelInstall', token: reply.approval.token })
  expect(await readdir(stage)).toEqual([])
  mocks.state.download = { ...original, version: '0.9' }
  expect(await invoke(sender, { kind: 'prepareUpdate', profileId: 'default', id })).toEqual({
    ok: true,
    upToDate: true
  })
  expect(await readdir(stage)).toEqual([])
  expect(await mocks.state.profile?.list()).toMatchObject([{ version: '1.0' }])
})

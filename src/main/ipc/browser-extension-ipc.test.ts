import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserExtensionReply } from '../../shared/browser-extensions'
import { BrowserExtensionProfile } from '../browser/extensions/browser-extension-profile'
import { summarizeManifestPermissions } from '../browser/extensions/package/extension-manifest'
import { registerBrowserExtensionHandlers } from './browser-extension-ipc'

const mocks = vi.hoisted(() => {
  type Invoke = (event: unknown, input: unknown) => Promise<BrowserExtensionReply>
  const state: {
    root: string
    handler?: Invoke
    profile?: BrowserExtensionProfile
    manifest?: Record<string, unknown>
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
vi.mock('../browser/extensions/package/web-store-download', () => ({
  downloadWebStoreCrx: async () => ({
    publicKey: Buffer.from('developer key fixture'),
    archive: Buffer.from(
      zipSync({ 'manifest.json': Buffer.from(JSON.stringify(mocks.state.manifest)) })
    )
  })
}))

const id = 'abcdefghijklmnopabcdefghijklmnop'
const original = {
  name: 'Fixture',
  version: '1.0',
  manifest_version: 3,
  permissions: ['storage'],
  optional_permissions: ['proxy'],
  optional_host_permissions: ['https://known.example.test/*'],
  externally_connectable: { ids: ['a'.repeat(32)] }
}
const update = {
  ...original,
  version: '1.1',
  permissions: ['storage', 'debugger', 'proxy', 'webRequest'],
  host_permissions: ['https://known.example.test/*'],
  optional_permissions: ['cookies'],
  optional_host_permissions: ['<all_urls>'],
  externally_connectable: undefined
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
  await writeFile(join(initial, 'manifest.json'), JSON.stringify(original))
  await profile.install(id, initial, {
    name: original.name,
    version: original.version,
    ...summarizeManifestPermissions(original)
  })
  mocks.state.profile = profile
  mocks.state.manifest = update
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
    version: '1.1',
    previousVersion: '1.0',
    addedAccess: {
      permissions: ['debugger', 'proxy', 'webRequest'],
      hostPermissions: ['https://known.example.test/*'],
      optionalPermissions: ['cookies'],
      optionalHostPermissions: ['<all_urls>'],
      externallyConnectable: { sites: [], extensionIds: ['*'] }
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
  mocks.state.manifest = { ...original, version: '0.9' }
  expect(await invoke(sender, { kind: 'prepareUpdate', profileId: 'default', id })).toEqual({
    ok: true,
    upToDate: true
  })
  expect(await readdir(stage)).toEqual([])
  expect(await mocks.state.profile?.list()).toMatchObject([{ version: '1.0' }])
})

it('discards an update with invalid staged metadata without producing a token', async () => {
  mocks.state.manifest = { ...update, version: 'invalid' }
  expect(await invoke(renderer(), { kind: 'prepareUpdate', profileId: 'default', id })).toEqual({
    ok: false
  })
  const stage = join(mocks.state.root, 'Browser Extensions', 'staging')
  expect(await readdir(stage)).toEqual([])
  expect(await mocks.state.profile?.list()).toMatchObject([{ version: '1.0', enabled: true }])
})

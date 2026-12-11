import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExtensionWorkerApiHost, type ExtensionProtocolSession } from './worker-api-host'
import type { WorkerGrant } from './worker-load'
import { EXTENSION_WORKER_CALL, WORKER_EVENT_PROOF_PREFIX } from './worker-protocol'

// The mock factory needs an EventEmitter before Vitest evaluates static imports.
const desktop = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const state = { authorization: vi.fn(), decodeImage: vi.fn(), pending: false }
  class NativeNotification extends EventEmitter {
    static shown: NativeNotification[] = []
    static isSupported = () => true
    visible = false

    constructor(readonly options: Electron.NotificationConstructorOptions) {
      super()
    }

    show() {
      NativeNotification.shown.push(this)
      if (!state.pending) {
        this.deliver()
      }
    }

    deliver() {
      this.visible = true
      this.emit('show')
    }

    close() {
      this.visible = false
      this.emit('close', { reason: 'applicationHidden' })
    }
  }
  return { state, NativeNotification, app: new EventEmitter() }
})
const { NativeNotification } = desktop
vi.mock('electron', () => ({
  app: desktop.app,
  Notification: desktop.NativeNotification,
  nativeImage: { createFromBuffer: desktop.state.decodeImage }
}))
vi.mock('../../../ipc/notification-authorization-status', () => ({
  readNotificationAuthorizationStatus: desktop.state.authorization
}))

const id = 'abcdefghijklmnopabcdefghijklmnop'
const otherId = 'ponmlkjihgfedcbaponmlkjihgfedcba'
const options = { type: 'basic', title: 'Example', message: 'You have mail' }
const events = [
  'notifications.onClicked',
  'notifications.onClosed',
  'notifications.onButtonClicked',
  'notifications.onPermissionLevelChanged'
]
const hosts: ExtensionWorkerApiHost[] = []

function fixture() {
  let handler: Parameters<Electron.Protocol['handle']>[1] | undefined
  let admitted = true
  const workers = new EventEmitter()
  const extensions = new EventEmitter()
  const loaded = new Map<string, Electron.Extension>()
  const running = new Map<
    number,
    {
      scope: string
      scriptURL: string
      isDestroyed: () => boolean
      startTask: () => { end: () => void }
    }
  >()
  const session: ExtensionProtocolSession = {
    protocol: {
      handle: (_scheme, serve) => {
        handler = serve
      },
      unhandle: () => {
        handler = undefined
      }
    },
    extensions: {
      getExtension: (extensionId) => loaded.get(extensionId) ?? null,
      on: vi.fn().mockImplementation(extensions.on.bind(extensions)),
      off: vi.fn().mockImplementation(extensions.off.bind(extensions))
    },
    serviceWorkers: {
      on: vi.fn().mockImplementation(workers.on.bind(workers)),
      off: vi.fn().mockImplementation(workers.off.bind(workers)),
      getWorkerFromVersionID: (version) => running.get(version),
      getAllRunning: () =>
        Object.fromEntries(
          [...running].map(([versionId, worker]) => [
            versionId,
            { versionId, scope: worker.scope, scriptUrl: worker.scriptURL, renderProcessId: 1 }
          ])
        ),
      startWorkerForScope: async () => {
        throw new Error('Fixture worker was not running')
      }
    }
  }
  const host = new ExtensionWorkerApiHost(
    session,
    () => admitted,
    () => ({ tabs: [], currentWindowId: null })
  )
  hosts.push(host)

  function load({
    extensionId = id,
    path = '/admitted/extension',
    token = 'a'.repeat(64),
    granted = true
  } = {}) {
    const scope = `chrome-extension://${extensionId}/`
    const extension = {
      id: extensionId,
      path,
      name: 'Notification fixture',
      url: scope,
      dynamicId: extensionId,
      version: '1',
      manifest: {}
    }
    const grant: WorkerGrant = {
      path,
      token,
      scriptPath: 'worker.js',
      shimPath: 'private/shim.js',
      permissions: new Set(granted ? ['notifications'] : []),
      hosts: []
    }
    loaded.set(extensionId, extension)
    host.admit(extensionId, grant)
    const versionId = running.size + 1
    running.set(versionId, {
      scope,
      scriptURL: scope + grant.scriptPath,
      isDestroyed: () => false,
      startTask: () => ({ end() {} })
    })

    async function request(method: string, args: unknown[] = [], credential = token) {
      if (!handler) {
        throw new Error('Missing Session worker protocol')
      }
      return handler(
        Object.assign(
          new Request(EXTENSION_WORKER_CALL, {
            method: 'POST',
            body: JSON.stringify({ method, args, token: credential })
          }),
          { initiatorOrigin: scope.slice(0, -1) }
        )
      )
    }
    async function call(method: string, ...args: unknown[]) {
      return (await request(`notifications.${method}`, args)).json()
    }
    async function listen(nonce: string, prove = true) {
      if (prove) {
        workers.emit(
          'console-message',
          {},
          {
            versionId,
            source: 'console-api',
            sourceUrl: scope + grant.shimPath,
            message: WORKER_EVENT_PROOF_PREFIX + createHash('sha256').update(nonce).digest('hex')
          }
        )
      }
      return request('events.open', [{ nonce, events }])
    }
    return {
      request,
      call,
      listen,
      unload: () => {
        loaded.delete(extensionId)
        extensions.emit('extension-unloaded', {}, extension)
      }
    }
  }
  return {
    load,
    retire: () => {
      admitted = false
    }
  }
}

async function eventReader(response: Response) {
  expect(response.status).toBe(200)
  const stream = response.body!.getReader()
  await stream.read()
  return async () => JSON.parse(new TextDecoder().decode((await stream.read()).value))
}

beforeEach(() => {
  desktop.state.authorization.mockReset().mockResolvedValue('authorized')
  desktop.state.decodeImage.mockReset()
  desktop.state.pending = false
  NativeNotification.shown = []
  vi.stubEnv('QUIRKY_BACKGROUND_LAUNCH', '0')
  vi.stubEnv('QUIRKY_E2E_FOREGROUND', '1')
  vi.stubEnv('QUIRKY_QUIRKYD_SIDECAR', '0')
})

afterEach(() => {
  for (const host of hosts.splice(0)) {
    host.close()
  }
  for (const notification of NativeNotification.shown) {
    if (!notification.visible && notification.listenerCount('show')) {
      notification.deliver()
    }
  }
  vi.unstubAllEnvs()
})

describe('extension notifications over the Session protocol', () => {
  it('binds IDs and native input to the exact extension and Session, including replacement and unload', async () => {
    const primary = fixture()
    const a = primary.load()
    const neighbor = primary.load({ extensionId: otherId })
    const b = fixture().load({ token: 'b'.repeat(64) })
    const fromA = await eventReader(await a.listen('1'.repeat(64)))
    const fromNeighbor = await eventReader(await neighbor.listen('2'.repeat(64)))
    const fromB = await eventReader(await b.listen('3'.repeat(64)))
    expect((await b.request('notifications.getAll', [], 'a'.repeat(64))).status).toBe(403)
    for (const caller of [a, neighbor, b]) {
      expect(await caller.call('create', 'shared', options)).toEqual({ ok: true, value: 'shared' })
    }
    const [old, beside, separate] = NativeNotification.shown
    expect(
      await a.call('update', 'shared', {
        message: 'Updated',
        buttons: [{ title: 'One' }, { title: 'Two' }, { title: 'Ignored' }]
      })
    ).toEqual({ ok: true, value: true })
    const replacement = NativeNotification.shown.at(-1)!
    expect(old.visible).toBe(false)
    expect(replacement.options).toMatchObject({
      title: 'Extension: Notification fixture — Example',
      body: 'Updated'
    })
    expect(replacement.options.actions?.map(({ text }) => text)).toEqual(['One', 'Two'])
    old.emit('close', {})
    old.emit('click')
    replacement.emit('action', { actionIndex: 2 })
    replacement.emit('action', { actionIndex: 1 })
    expect(await fromA()).toEqual({ event: 'notifications.onButtonClicked', args: ['shared', 1] })
    replacement.emit('click')
    expect(await fromA()).toEqual({ event: 'notifications.onClicked', args: ['shared'] })
    expect(await a.call('getAll')).toEqual({ ok: true, value: {} })
    expect(await a.call('clear', 'shared')).toEqual({ ok: true, value: false })
    expect(await a.call('update', 'shared', {})).toEqual({ ok: true, value: false })
    expect(await neighbor.call('getAll')).toEqual({ ok: true, value: { shared: true } })
    expect(await b.call('getAll')).toEqual({ ok: true, value: { shared: true } })
    beside.emit('close', {})
    expect(await fromNeighbor()).toEqual({
      event: 'notifications.onClosed',
      args: ['shared', true]
    })
    expect(await b.call('clear', 'shared')).toEqual({ ok: true, value: true })
    expect(separate.visible).toBe(false)
    expect(await fromB()).toEqual({ event: 'notifications.onClosed', args: ['shared', false] })

    await a.call('create', 'shared', options)
    const unloaded = NativeNotification.shown.at(-1)!
    a.unload()
    expect(unloaded.visible).toBe(false)
    const reload = primary.load({ token: 'c'.repeat(64) })
    const fromReload = await eventReader(await reload.listen('4'.repeat(64)))
    unloaded.emit('click')
    expect((await a.request('notifications.getAll')).status).toBe(403)
    expect(await reload.call('getAll')).toEqual({ ok: true, value: {} })
    await reload.call('create', 'shared', options)
    NativeNotification.shown.at(-1)!.emit('close', { reason: 'timedOut' })
    expect(await fromReload()).toEqual({ event: 'notifications.onClosed', args: ['shared', false] })
  })

  it('limits repeat displays without removing existing notifications or affecting a sibling', async ({
    onTestFinished
  }) => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    onTestFinished(() => clock.mockRestore())
    const session = fixture()
    const a = session.load()
    const neighbor = session.load({ extensionId: otherId })
    for (let display = 0; display < 8; display++) {
      expect(await a.call('create', `item-${display}`, options)).toMatchObject({ ok: true })
    }

    expect(await a.call('update', 'item-0', { title: 'Too early' })).toEqual({
      ok: true,
      value: false
    })
    expect(await a.call('create', 'too-early', options)).toMatchObject({ ok: false })
    expect(NativeNotification.shown[0].visible).toBe(true)
    expect(await neighbor.call('create', 'neighbor', options)).toMatchObject({ ok: true })

    clock.mockReturnValue(60_000)
    expect(await a.call('create', 'next-window', options)).toEqual({
      ok: true,
      value: 'next-window'
    })
  })

  it('requires the manifest grant and native proof, and fails closed without authorized desktop delivery', async () => {
    const session = fixture()
    const denied = session.load({ granted: false })
    const admitted = fixture().load()
    expect(await denied.call('getPermissionLevel')).toMatchObject({
      ok: false,
      error: expect.stringContaining('permission')
    })
    expect(await denied.call('create', options)).toMatchObject({ ok: false })
    expect((await denied.listen('1'.repeat(64))).status).toBe(403)
    expect((await admitted.listen('1'.repeat(64), false)).status).toBe(409)
    const next = await eventReader(await admitted.listen('2'.repeat(64)))
    expect(await admitted.call('getPermissionLevel')).toEqual({ ok: true, value: 'granted' })
    for (const authorization of ['denied', 'not-determined', null]) {
      desktop.state.authorization.mockResolvedValue(authorization)
      expect(await admitted.call('getPermissionLevel')).toEqual({ ok: true, value: 'denied' })
      expect(await admitted.call('create', options)).toMatchObject({ ok: false })
    }
    expect(await next()).toEqual({
      event: 'notifications.onPermissionLevelChanged',
      args: ['denied']
    })
    expect(await admitted.call('getAll')).toEqual({ ok: true, value: {} })
    expect(NativeNotification.shown).toEqual([])
  })

  it('drops failed notifications, closes pending native delivery on clear, and rejects retired work', async () => {
    const session = fixture()
    const a = session.load()
    desktop.state.pending = true
    expect(await a.call('create', null, options)).toEqual({
      ok: true,
      value: expect.stringMatching(/^[\da-f-]{36}$/)
    })
    NativeNotification.shown[0].emit('failed', {}, 'internal native failure')
    expect(await a.call('getAll')).toEqual({ ok: true, value: {} })
    await a.call('create', 'pending', options)
    const pending = NativeNotification.shown.at(-1)!
    expect(await a.call('clear', 'pending')).toEqual({ ok: true, value: true })
    pending.deliver()
    await Promise.resolve()
    expect(pending.visible).toBe(false)

    const authorization = Promise.withResolvers<string>()
    const queried = Promise.withResolvers<void>()
    desktop.state.authorization.mockImplementationOnce(() => {
      queried.resolve()
      return authorization.promise
    })
    const request = a.request('notifications.create', [options])
    await queried.promise
    session.retire()
    authorization.resolve('authorized')
    expect((await request).status).toBe(403)
    expect(await (await a.request('notifications.getAll')).text()).toBe('')
    expect(NativeNotification.shown).toHaveLength(2)
  })

  it('only decodes bounded PNG bytes from the admitted package and falls back to text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quirky-extension-icons-'))
    try {
      const path = join(root, 'package')
      await mkdir(path)
      const icon = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l5kAAAAASUVORK5CYII=',
        'base64'
      )
      const oversized = Buffer.from(icon)
      oversized.writeUInt32BE(513, 16)
      await Promise.all([
        writeFile(join(path, 'icon.png'), icon),
        writeFile(join(path, 'oversized.png'), oversized),
        writeFile(join(root, 'outside.png'), icon),
        symlink(join(root, 'outside.png'), join(path, 'link.png'))
      ])
      const image = { isEmpty: () => false }
      desktop.state.decodeImage.mockReturnValue(image)
      const a = fixture().load({ path })
      expect(await a.call('create', 'icon', { ...options, iconUrl: `/icon.png` })).toEqual({
        ok: true,
        value: 'icon'
      })
      expect(NativeNotification.shown.at(-1)?.options.icon).toBe(image)
      for (const url of [
        'https://network.test/icon.png',
        `chrome-extension://${otherId}/icon.png`,
        `file://${root}/outside.png`,
        '../outside.png',
        'link.png',
        'oversized.png',
        '%2ficon.png',
        '%zz.png'
      ]) {
        expect(await a.call('update', 'icon', { iconUrl: url })).toEqual({ ok: true, value: true })
        expect(NativeNotification.shown.at(-1)?.options).toMatchObject({
          icon: undefined,
          body: options.message
        })
      }
      expect(desktop.state.decodeImage.mock.calls).toEqual([[icon]])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

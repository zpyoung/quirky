import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileExtensionUrlPattern } from './chromium-pattern'
import { ExtensionWorkerEvents, type ServiceWorkers } from './worker-events'
import { WORKER_EVENT_PROOF_PREFIX } from './worker-protocol'

const id = 'abcdefghijklmnopabcdefghijklmnop'
const scope = `chrome-extension://${id}/`

it('delivers only after proof from the exact native worker, and wakes a stopped listener', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-worker-install-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  let current = true
  let version = 1
  let nativeScript = `${scope}unrelated.js`
  let running = true
  const worker = {
    scope,
    get scriptURL() {
      return nativeScript
    },
    isDestroyed: () => false,
    startTask: () => ({ end() {} })
  }
  const startWorkerForScope = vi.fn(async () => worker)
  const browser = {
    getAllRunning: (): Record<number, Electron.ServiceWorkerInfo> =>
      running
        ? { [version]: { versionId: version, scriptUrl: nativeScript, scope, renderProcessId: 4 } }
        : {},
    getWorkerFromVersionID: (requested) => (requested === version ? worker : undefined),
    startWorkerForScope
  } satisfies Omit<ServiceWorkers, 'on' | 'off'>
  const events = new ExtensionWorkerEvents(
    id,
    {
      path: '/extension/load',
      token: 'token',
      scriptPath: 'worker.js',
      shimPath: 'private/api.js',
      permissions: new Set(),
      hosts: [],
      action: {},
      installation: { marker: join(root, 'installed'), previousVersion: '2.4' }
    },
    browser,
    () => current
  )
  const proof = (nonce: string) =>
    events.proof({
      source: 'console-api',
      versionId: version,
      level: 0,
      lineNumber: 1,
      sourceUrl: `${scope}private/api.js`,
      message: `${WORKER_EVENT_PROOF_PREFIX}${createHash('sha256').update(nonce).digest('hex')}`
    })
  const subscribe = (nonce: string) =>
    events.open(
      { nonce, events: ['commands.onCommand', 'runtime.onInstalled', 'action.onClicked'] },
      {}
    )
  const nonce = 'a'.repeat(64)
  expect(subscribe(nonce).status).toBe(409)
  proof(nonce)
  expect(subscribe(nonce).status).toBe(409)
  nativeScript = `${scope}worker.js`
  running = false
  proof(nonce)
  expect(subscribe(nonce).status).toBe(409)
  running = true
  expect(events.open({ nonce, events: ['contextMenus.onClicked'] }, {}).status).toBe(403)
  const first = subscribe(nonce)
  expect(first.status).toBe(200)
  expect(subscribe(nonce).status).toBe(409)
  const oldStream = first.body!.getReader()
  await oldStream.read()
  expect(JSON.parse(new TextDecoder().decode((await oldStream.read()).value))).toEqual({
    event: 'runtime.onInstalled',
    args: [{ reason: 'update', previousVersion: '2.4' }]
  })
  events.stopped(1)
  await expect(oldStream.read()).rejects.toThrow('channel ended')
  expect(events.emit('commands.onCommand', ['toggle'])).toBe(true)
  expect(startWorkerForScope).toHaveBeenCalledWith(scope)
  version = 2
  const next = 'b'.repeat(64)
  proof(next)
  const stream = subscribe(next).body!.getReader()
  const decoder = new TextDecoder()
  expect(decoder.decode((await stream.read()).value)).toBe('\n')
  expect(JSON.parse(decoder.decode((await stream.read()).value))).toEqual({
    event: 'commands.onCommand',
    args: ['toggle']
  })
  let selected = true
  const gesture = {
    id: 17,
    contents: { getURL: () => 'about:blank', getTitle: () => '' },
    windowId: 7,
    expires: Date.now() + 3_000,
    current: () => selected
  }
  const dispatch = () => events.emit('action.onClicked', [{ id: 17 }], gesture)
  expect(dispatch()).toBe(true)
  const proofOfClick = JSON.parse(decoder.decode((await stream.read()).value)).gesture
  expect(events.takeGesture(proofOfClick)).toBe(gesture)
  expect(events.takeGesture(proofOfClick)).toBeUndefined()
  expect(dispatch()).toBe(true)
  const stale = JSON.parse(decoder.decode((await stream.read()).value)).gesture
  selected = false
  expect(events.takeGesture(stale)).toBeUndefined()
  selected = true
  expect(events.takeGesture(stale)).toBeUndefined()
  expect(events.emit('action.onClicked', [{ id: 17 }])).toBe(true)
  expect(JSON.parse(decoder.decode((await stream.read()).value))).toEqual({
    event: 'action.onClicked',
    args: [{ id: 17 }]
  })
  current = false
  expect(events.emit('commands.onCommand', ['forbidden'])).toBe(false)
  events.close()
  await expect(stream.read()).rejects.toThrow('channel ended')
})

it.each([false, true])(
  'wakes only for an admitted request and rechecks the registration (changed=%s)',
  async (changed) => {
    const host = compileExtensionUrlPattern('https://site.test/*', 'host')
    if (!host) {
      throw new Error('Expected a valid host permission')
    }
    const event = 'webRequest.onBeforeRequest' as const
    let version = 1
    const worker = {
      scope,
      scriptURL: `${scope}worker.js`,
      isDestroyed: () => false,
      startTask: () => ({ end() {} })
    }
    const starting = Promise.withResolvers<typeof worker>()
    const startWorkerForScope = vi.fn(() => starting.promise)
    const events = new ExtensionWorkerEvents(
      id,
      {
        path: '/extension/load',
        token: 'token',
        scriptPath: 'worker.js',
        shimPath: 'private/api.js',
        permissions: new Set(['webRequest']),
        hosts: [host]
      },
      {
        getAllRunning: () => ({
          [version]: { versionId: version, scriptUrl: worker.scriptURL, scope, renderProcessId: 4 }
        }),
        getWorkerFromVersionID: (requested) => (requested === version ? worker : undefined),
        startWorkerForScope
      },
      () => true
    )
    onTestFinished(() => events.close())
    function subscribe(nonce: string, urls: string[]) {
      events.proof({
        source: 'console-api',
        versionId: version,
        level: 0,
        lineNumber: 1,
        sourceUrl: `${scope}private/api.js`,
        message: `${WORKER_EVENT_PROOF_PREFIX}${createHash('sha256').update(nonce).digest('hex')}`
      })
      return events.open(
        {
          nonce,
          events: [event],
          webRequests: [
            { id: 4, event, filter: { urls, types: ['xmlhttprequest'], tabId: 7, windowId: 3 } }
          ]
        },
        {}
      )
    }
    const tab = { id: 7, windowId: 3 }
    function observe(path: string, requestId: number, windowId = tab.windowId) {
      events.observe(
        event,
        {
          url: `https://site.test/${path}`,
          id: requestId,
          webContentsId: tab.id,
          resourceType: 'xhr',
          timestamp: 1,
          method: 'GET',
          initiatorOrigin: 'https://site.test'
        },
        { ...tab, windowId }
      )
    }

    expect(subscribe('a'.repeat(64), ['https://site.test/docs/*']).status).toBe(200)
    events.stopped(version)
    observe('unrelated', 1)
    observe('docs/old', 2, 4)
    expect(startWorkerForScope).not.toHaveBeenCalled()
    for (let i = 0; i < 20; i++) {
      observe('docs/queued', 3)
    }
    expect(startWorkerForScope.mock.calls).toEqual([[scope]])
    starting.resolve(worker)

    version++
    const stream = subscribe('b'.repeat(64), [
      changed ? 'https://site.test/docs/new*' : 'https://site.test/docs/*'
    ]).body!.getReader()
    observe('docs/new', 4)
    await stream.read()
    const delivered = await stream.read()
    expect(JSON.parse(new TextDecoder().decode(delivered.value))).toMatchObject({
      event,
      args: [{ requestId: changed ? '4' : '3', tabId: 7 }, 4]
    })
  }
)

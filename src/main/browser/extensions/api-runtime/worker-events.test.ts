import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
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
    events.open({ nonce, events: ['commands.onCommand', 'runtime.onInstalled'] }, {})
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
  current = false
  expect(events.emit('commands.onCommand', ['forbidden'])).toBe(false)
  events.close()
  await expect(stream.read()).rejects.toThrow('channel ended')
})

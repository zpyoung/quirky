import { mkdtempSync, rmSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { CardMode } from '../../../shared/harness-bridge/card-mode'
import { HARNESS_BRIDGE_LIMITS } from '../../../shared/harness-bridge/harness-bridge-frames'
import type { HarnessModuleContract } from '../../../shared/harness-bridge/harness-module-contracts'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { ChatCapabilities } from './chat-capabilities'
import { HarnessBridge } from './harness-bridge'
import type { HarnessBridgeOptions } from './harness-bridge-options'
import { HarnessBridgeRecords } from './harness-bridge-records'
import { listenForHarnessExtension, type HarnessBridgeSocket } from './harness-bridge-socket'
import { defineHostModule, hostEvent, hostRequest } from './host-module'
import { runSummary } from './host-modules'
import { projectKnowledge } from './project-knowledge-module'
import { present } from './present-module'
import { toolSelection } from './tool-selection-host'

const SCOPE = { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' }
const SESSION_FILE = '/pi/sessions/one.jsonl'
const RUN_FINISHED = { toolCalls: 2, toolFailures: 1, durationMs: 5 }

const slowContract = {
  id: 'slow',
  name: 'Slow',
  access: 'write',
  needs: [],
  requests: { wait: { params: z.object({}), result: z.null() } },
  events: { begin: z.object({}) },
  commands: { apply: { params: z.object({}), result: z.object({}), repeat: 'never' } }
} as const satisfies HarnessModuleContract

let stateDirectory: string
let records: HarnessBridgeRecords
let waits: unknown[]
const cleanups: (() => unknown)[] = []

/** Waits for ever unless told to stop; its command must not run twice. */
const slowModule = defineHostModule(slowContract, {
  requests: {
    wait: hostRequest(
      slowContract.requests.wait,
      (_params, { signal }) =>
        new Promise<null>(() => {
          waits.push('waiting')
          signal.addEventListener('abort', () => waits.push(signal.reason.code))
        })
    )
  },
  events: {
    begin: hostEvent(slowContract.events.begin, (_payload, call) =>
      call.command('apply', slowContract.commands.apply, {})
    )
  }
})

beforeEach(() => {
  waits = []
  stateDirectory = mkdtempSync(join(tmpdir(), 'harness-bridge-'))
  records = new HarnessBridgeRecords(() => openTestJournalHostDatabase(stateDirectory))
})
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

async function openBridge(options: Partial<HarnessBridgeOptions> = {}) {
  const refused: string[] = []
  const unconfirmed: [string, number][] = []
  const bridge = new HarnessBridge({
    scope: SCOPE,
    enabled: () => new Set(['run-summary', 'slow']),
    modules: [runSummary, toolSelection, slowModule],
    records,
    verifyExtension: () => true,
    onRefused: (reason) => refused.push(reason),
    onAbsent: () => {},
    onUnconfirmed: (module, waiting) => unconfirmed.push([module, waiting]),
    onCommandRefused: () => {},
    log: () => {},
    ...options
  })
  const socket = await listenForHarnessExtension(bridge.accept)
  cleanups.push(
    () => socket.close(),
    () => bridge.close()
  )
  return { bridge, socket, refused, unconfirmed }
}

type Frame = Record<string, unknown> & { type: string }

class Extension {
  readonly received: Frame[] = []
  closed = false

  constructor(private readonly socket: Socket) {
    createInterface({ input: socket }).on('line', (line) => this.received.push(JSON.parse(line)))
    socket.on('close', () => (this.closed = true))
    socket.on('error', () => {})
    cleanups.push(() => socket.destroy())
  }

  static connect({ path }: HarnessBridgeSocket): Extension {
    return new Extension(connect(path))
  }

  send(frame: Record<string, unknown>): void {
    this.socket.write(`${JSON.stringify(frame)}\n`)
  }

  hello(overrides: Record<string, unknown> = {}): void {
    this.send({
      type: 'hello',
      versions: [1],
      modules: ['run-summary', 'tool-selection', 'slow'],
      sessionFile: SESSION_FILE,
      reason: 'startup',
      ...overrides
    })
  }

  call(type: 'event' | 'request', overrides: Record<string, unknown> = {}): void {
    const body =
      type === 'event'
        ? { name: 'run-finished', payload: RUN_FINISHED }
        : { name: 'totals', params: {}, deadlineMs: 5_000 }
    this.send({
      type,
      id: 'call-1',
      scope: SCOPE,
      run: null,
      module: 'run-summary',
      ...body,
      ...overrides
    })
  }

  disconnect(): void {
    this.socket.destroy()
  }

  next(type: string | RegExp, id?: string): Promise<Frame> {
    return vi.waitFor(() => {
      const at = this.received.findIndex(
        (frame) =>
          (typeof type === 'string' ? frame.type === type : type.test(frame.type)) &&
          (id === undefined || frame.id === id)
      )
      if (at === -1) {
        throw new Error(`no ${type} in ${JSON.stringify(this.received)}`)
      }
      return this.received.splice(at, 1)[0]!
    })
  }
}

async function connected(options: Partial<HarnessBridgeOptions> = {}) {
  const host = await openBridge(options)
  host.bridge.sessionOpened(SESSION_FILE)
  const extension = Extension.connect(host.socket)
  extension.hello()
  await extension.next('welcome')
  return { ...host, extension }
}

/** Connects as a reloaded extension does: again while the host is still closing the last one. */
async function reconnected(socket: HarnessBridgeSocket): Promise<Extension> {
  for (;;) {
    const extension = Extension.connect(socket)
    extension.hello({ reason: 'reload' })
    const answer = await extension.next(/^(welcome|refused)$/)
    if (answer.type === 'welcome') {
      return extension
    }
    expect(answer.reason).toBe('already-connected')
  }
}

describe('connecting', () => {
  it('names the version, scope and modules both sides have', async () => {
    const { bridge, socket } = await openBridge({ enabled: () => new Set(['run-summary']) })
    bridge.sessionOpened(SESSION_FILE)
    const extension = Extension.connect(socket)
    extension.hello({ versions: [1, 7], modules: ['run-summary', 'slow', 'from-the-future'] })

    await expect(extension.next('welcome')).resolves.toMatchObject({
      version: 1,
      scope: SCOPE,
      modules: ['run-summary']
    })
  })

  it('says how the person set a module, at once and again as it changes', async () => {
    let cards: CardMode = 'on-request'
    const { bridge, socket } = await openBridge({
      enabled: () => new Set(['present']),
      modules: [present],
      settings: () => ({ present: { cards } })
    })
    bridge.sessionOpened(SESSION_FILE)
    const extension = Extension.connect(socket)
    extension.hello({ modules: ['present'], settings: true })
    await expect(extension.next('welcome')).resolves.toMatchObject({
      modules: ['present'],
      settings: { present: { cards: 'on-request' } }
    })
    cards = 'text'
    bridge.modulesChanged()
    // It leaves its own tool out, and still answers for the cards it has shown.
    await expect(extension.next('modules')).resolves.toMatchObject({
      modules: ['present'],
      settings: { present: { cards: 'text' } }
    })
    cards = 'automatic'
    bridge.runStarted('turn-1')
    await expect(extension.next('modules')).resolves.toMatchObject({
      settings: { present: { cards: 'automatic' } }
    })
    bridge.runStarted('turn-2')
    bridge.modulesChanged()
    cards = 'text'
    bridge.modulesChanged()
    await expect(extension.next('modules')).resolves.toMatchObject({
      settings: { present: { cards: 'text' } }
    })
  })

  it('takes reports away from an extension that can’t be told how they are set', async () => {
    let cards: CardMode = 'text'
    const { bridge, socket } = await openBridge({
      enabled: () => new Set(['present']),
      modules: [present],
      settings: () => ({ present: { cards } })
    })
    bridge.sessionOpened(SESSION_FILE)
    const extension = Extension.connect(socket)
    extension.hello({ modules: ['present'] })
    await expect(extension.next('welcome')).resolves.toMatchObject({ modules: [] })
    cards = 'automatic'
    bridge.modulesChanged()
    await expect(extension.next('modules')).resolves.toMatchObject({ modules: ['present'] })
  })

  it('answers an early extension only once Pi has named its session', async () => {
    const { bridge, socket } = await openBridge()
    const extension = Extension.connect(socket)
    extension.hello({ sessionFile: '/pi/sessions/another.jsonl' })
    // Its refusal comes after the host has had time to read the first one's hello.
    await Extension.connect(socket).next('refused')
    expect(extension.received).toEqual([])
    bridge.sessionOpened(SESSION_FILE)

    await expect(extension.next('refused')).resolves.toMatchObject({ reason: 'session-mismatch' })
    await vi.waitFor(() => expect(extension.closed).toBe(true))
  })

  it('lets Pi take its time to name the session after a good hello', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { bridge, socket, refused } = await openBridge()
    const extension = Extension.connect(socket)
    extension.hello()
    // Its refusal comes after the host has had time to read the first one's hello.
    await Extension.connect(socket).next('refused')
    vi.advanceTimersByTime(60_000)
    bridge.sessionOpened(SESSION_FILE)

    await extension.next('welcome')
    expect(refused).toEqual(['already-connected'])
  })

  it.each([
    ['version-unsupported', { versions: [99] }, {}],
    ['extension-changed', {}, { verifyExtension: () => false }],
    ['invalid-hello', { versions: 'all' }, {}]
  ])('refuses with %s', async (reason, hello, options) => {
    const { bridge, socket, refused } = await openBridge(options)
    bridge.sessionOpened(SESSION_FILE)
    const extension = Extension.connect(socket)
    extension.hello(hello)

    await expect(extension.next('refused')).resolves.toMatchObject({ reason })
    expect(refused).toEqual([reason])
  })

  it('notices an extension that never connects, and one that leaves', async () => {
    const onAbsent = vi.fn()
    const { bridge, socket } = await openBridge({ onAbsent, connectDeadlineMs: 1 })
    bridge.sessionOpened(SESSION_FILE)
    await vi.waitFor(() => expect(onAbsent).toHaveBeenCalledOnce())
    const extension = await reconnected(socket)
    extension.disconnect()

    await vi.waitFor(() => expect(onAbsent).toHaveBeenCalledTimes(2))
  })

  it('turns a second connection away and keeps the first', async () => {
    const { socket, extension } = await connected()
    const second = Extension.connect(socket)

    await expect(second.next('refused')).resolves.toMatchObject({ reason: 'already-connected' })
    extension.call('request')
    await expect(extension.next('reply')).resolves.toMatchObject({ ok: true })
  })

  it('ends a connection that speaks for another session, storing nothing', async () => {
    const { extension, refused } = await connected()
    extension.call('event', { scope: { ...SCOPE, session: 'chat-2' } })

    await expect(extension.next('refused')).resolves.toMatchObject({ reason: 'session-mismatch' })
    await vi.waitFor(() => expect(extension.closed).toBe(true))
    expect(refused).toEqual(['session-mismatch'])
    expect(records.eventPayloads('chat-2', 'run-summary', 'run-finished')).toEqual([])
    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([])
  })

  it('drops a message over the size limit', async () => {
    const { extension } = await connected()
    extension.call('event', {
      payload: { ...RUN_FINISHED, padding: 'x'.repeat(HARNESS_BRIDGE_LIMITS.frameBytes) }
    })

    await vi.waitFor(() => expect(extension.closed).toBe(true))
    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([])
  })
})

describe('calls', () => {
  it.each([
    ['invalid', { payload: { toolCalls: -1 } }],
    ['unknown-message', { name: 'constructor' }],
    ['module-off', { module: 'from-the-future' }],
    ['run-mismatch', { run: 9 }]
  ])('refuses an event with %s and stores nothing', async (code, overrides) => {
    const { extension } = await connected()
    extension.call('event', overrides)

    await expect(extension.next('nack')).resolves.toMatchObject({ id: 'call-1', error: { code } })
    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([])
  })

  it('stops a module the moment it is turned off', async () => {
    const on = new Set(['run-summary'])
    const { extension } = await connected({ enabled: () => on })
    extension.call('event')
    await extension.next('ack')
    on.clear()
    extension.call('event', { id: 'call-2' })

    await expect(extension.next('nack')).resolves.toMatchObject({ error: { code: 'module-off' } })
    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toHaveLength(1)
  })

  it('takes a module up again, with what it left open, when it is turned back on', async () => {
    const on = new Set(['run-summary'])
    const { bridge, extension } = await connected({ enabled: () => on })
    extension.call('event')
    const { id } = await extension.next('command')
    on.clear()
    bridge.modulesChanged()
    await expect(extension.next('modules')).resolves.toMatchObject({ modules: [] })
    on.add('run-summary')
    bridge.modulesChanged()

    await expect(extension.next('modules')).resolves.toMatchObject({ modules: ['run-summary'] })
    await expect(extension.next('command')).resolves.toMatchObject({ id })
    extension.call('event', { id: 'call-2' })
    await expect(extension.next('ack', 'call-2')).resolves.toBeDefined()
  })

  it('lets a module go of what it holds once it is off, and again at the end', async () => {
    const on = new Set(['run-summary', 'slow'])
    const stopped: string[] = []
    const { bridge } = await openBridge({
      enabled: () => on,
      modules: [runSummary, slowModule].map((module) => ({
        ...module,
        stopped: () => stopped.push(module.contract.id)
      }))
    })
    bridge.modulesChanged()
    expect(stopped).toEqual([])
    on.delete('slow')
    bridge.modulesChanged()
    expect(stopped).toEqual(['slow'])
    bridge.close()
    expect(stopped).toEqual(['slow', 'run-summary', 'slow'])
  })

  it('files an event under the turn its run belongs to, waiting for a run just ahead', async () => {
    const { bridge, extension } = await connected()
    extension.call('event', { run: 1 })
    bridge.runStarted('turn-1')
    await extension.next('ack')

    const { db } = openTestJournalHostDatabase(stateDirectory)
    expect(db.prepare('SELECT turn_id FROM journal_harness_events').all()).toEqual([
      expect.objectContaining({ turn_id: 'turn-1' })
    ])
  })

  it('files what follows a person’s message under their turn, in the run it reached', async () => {
    const { bridge, extension } = await connected()
    bridge.runStarted('turn-1')
    bridge.runContinuesIn('turn-2')
    extension.call('event', { run: 1 })
    await extension.next('ack')

    const { db } = openTestJournalHostDatabase(stateDirectory)
    expect(db.prepare('SELECT turn_id FROM journal_harness_events').all()).toEqual([
      expect.objectContaining({ turn_id: 'turn-2' })
    ])
  })

  it('lets no module act that was turned off while its call waited for a run', async () => {
    const on = new Set(['run-summary'])
    const { bridge, extension } = await connected({ enabled: () => on })
    extension.call('event', { run: 1 })
    extension.call('event', { id: 'event-2', run: 3 })
    // Refused at once, so the one before it has arrived and waits.
    await extension.next('nack', 'event-2')
    on.clear()
    bridge.modulesChanged()
    bridge.runStarted('turn-1')
    await expect(extension.next('nack', 'call-1')).resolves.toMatchObject({
      error: { code: 'module-off' }
    })
    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([])
  })

  it('stores and acts on a repeated event once, across connections too', async () => {
    const { socket, extension } = await connected()
    extension.call('event')
    await extension.next('ack')
    await extension.next('command')
    extension.call('event')
    await extension.next('ack')
    extension.disconnect()
    const again = await reconnected(socket)
    again.call('event')
    await again.next('ack')

    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([RUN_FINISHED])
    expect(records.unconfirmedCommands('chat-1')).toHaveLength(1)
  })

  it('keeps what a chat changed before a restart with what it changes after it', async () => {
    const files = Array.from({ length: 48 }, (_, at) => `src/${at}.ts`)
    const report = async (process: string, payload: Record<string, string[]>, times = 1) => {
      const { bridge, socket } = await openBridge({
        scope: { ...SCOPE, generation: process },
        enabled: () => new Set(['project-knowledge']),
        modules: [projectKnowledge]
      })
      bridge.sessionOpened(SESSION_FILE)
      const extension = Extension.connect(socket)
      extension.hello({ modules: ['project-knowledge'] })
      await extension.next('welcome')
      for (let sent = 0; sent < times; sent += 1) {
        const scope = { ...SCOPE, generation: process }
        const focus = { module: 'project-knowledge', name: 'focus', payload }
        extension.call('event', { ...focus, id: process, scope })
        await extension.next('ack')
      }
      bridge.close()
    }
    await report('process-1', { words: ['import'], files, symbols: ['retryImport', 'open'] })
    await report('process-2', { words: ['again'], files: ['new.ts'], symbols: ['open'] }, 2)

    expect(records.eventPayloads('chat-1', 'project-knowledge', 'focus')).toEqual([
      { words: ['again'], files: [...files.slice(1), 'new.ts'], symbols: ['retryImport', 'open'] }
    ])
  })

  it('authorizes a repeated question again instead of repeating its answer', async () => {
    let granted = true
    const capabilities = new ChatCapabilities(
      { host: 'local', workspace: 'folder:notes', workspaceKind: 'folder', session: 'chat-1' },
      {
        plugins: {
          findable: async () => granted,
          list: async () => ({ capabilities: [], complete: true }),
          read: async () =>
            granted
              ? { kind: 'result', text: 'private' }
              : { kind: 'refused', reason: 'not-granted' }
        }
      },
      () => {}
    )
    const { extension } = await connected({
      enabled: () => new Set(['tool-selection']),
      capabilities
    })
    const invoke = {
      module: 'tool-selection',
      name: 'invoke',
      params: { id: 'plugin:show', input: {}, toolCallId: 'tool-1' }
    }
    extension.call('request', invoke)
    await expect(extension.next('reply')).resolves.toMatchObject({ result: { text: 'private' } })
    granted = false
    extension.call('request', invoke)

    await expect(extension.next('reply')).resolves.toMatchObject({
      ok: true,
      result: { kind: 'refused', reason: 'not-granted' }
    })
  })

  it('refuses an id used again for something else', async () => {
    const { extension } = await connected()
    extension.call('event')
    await extension.next('ack')
    extension.call('event', { payload: { ...RUN_FINISHED, toolCalls: 3 } })

    await expect(extension.next('nack')).resolves.toMatchObject({ error: { code: 'id-reused' } })
  })

  it('stops work at its deadline, on a cancel and on a disconnect', async () => {
    const { extension } = await connected()
    const wait = { module: 'slow', name: 'wait' }
    extension.call('request', { ...wait, id: 'late', deadlineMs: 1 })
    await expect(extension.next('reply', 'late')).resolves.toMatchObject({
      ok: false,
      error: { code: 'expired' }
    })
    extension.call('request', { ...wait, id: 'unwanted' })
    await vi.waitFor(() => expect(waits).toEqual(['waiting', 'expired', 'waiting']))
    extension.send({ type: 'cancel', id: 'unwanted', scope: SCOPE })
    await expect(extension.next('reply', 'unwanted')).resolves.toMatchObject({
      ok: false,
      error: { code: 'cancelled' }
    })
    extension.call('request', { ...wait, id: 'cut-off' })
    extension.call('request', { id: 'after' })
    await extension.next('reply', 'after')
    extension.disconnect()

    await vi.waitFor(() =>
      expect(waits).toEqual(['waiting', 'expired', 'waiting', 'cancelled', 'waiting', 'cancelled'])
    )
  })

  it('stores nothing for an event cancelled before its run was known', async () => {
    const { bridge, extension } = await connected()
    extension.call('event', { run: 1 })
    extension.send({ type: 'cancel', id: 'call-1', scope: SCOPE })
    await expect(extension.next('nack')).resolves.toMatchObject({ error: { code: 'cancelled' } })
    bridge.runStarted('turn-1')
    extension.call('request')
    await extension.next('reply')

    expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([])
  })

  it('refuses a deadline over the limit', async () => {
    const { extension } = await connected()
    extension.call('request', { deadlineMs: HARNESS_BRIDGE_LIMITS.deadlineMs + 1 })

    await expect(extension.next('reply')).resolves.toMatchObject({ error: { code: 'invalid' } })
  })

  it('never acknowledges an event it could not store', async () => {
    const database = openTestJournalHostDatabase(stateDirectory)
    const small = new HarnessBridgeRecords(() => database, 1)
    const { extension } = await connected({ records: small })
    extension.call('event')
    await extension.next('ack')
    extension.call('event', { id: 'call-2' })
    await expect(extension.next('nack')).resolves.toMatchObject({ error: { code: 'storage-full' } })

    database.close()
    extension.call('event', { id: 'call-3' })
    await expect(extension.next('nack')).resolves.toMatchObject({
      error: { code: 'storage-unavailable' }
    })
  })
})

describe('commands nobody confirmed', () => {
  const SHOWN = { type: 'reply', scope: SCOPE, ok: true, result: { shown: true } }

  it('says so until the same command, sent again, is confirmed', async () => {
    const { socket, extension, unconfirmed } = await connected({ commandDeadlineMs: 1 })
    extension.call('event')
    const { id, params } = await extension.next('command')
    await vi.waitFor(() => expect(unconfirmed).toEqual([['run-summary', 1]]))

    extension.disconnect()
    const again = await reconnected(socket)
    await expect(again.next('command')).resolves.toMatchObject({ id, params })
    again.send({ ...SHOWN, id })
    // A second answer to the same command settles nothing more.
    again.send({ ...SHOWN, id })

    await vi.waitFor(() => expect(unconfirmed.at(-1)).toEqual(['run-summary', 0]))
    expect(records.unconfirmedCommands('chat-1')).toEqual([])
  })

  it('are not all confirmed while one is still open', async () => {
    const { socket, extension, unconfirmed } = await connected()
    extension.call('event')
    extension.call('event', { id: 'event-2' })
    const first = await extension.next('command')
    const second = await extension.next('command')
    extension.disconnect()
    await vi.waitFor(() => expect(unconfirmed.at(-1)).toEqual(['run-summary', 2]))

    const again = await reconnected(socket)
    again.send({ ...SHOWN, id: first.id })
    await vi.waitFor(() => expect(records.unconfirmedCommands('chat-1')).toHaveLength(1))
    expect(unconfirmed).not.toContainEqual(['run-summary', 0])

    again.send({ ...SHOWN, id: second.id })
    await vi.waitFor(() => expect(unconfirmed.at(-1)).toEqual(['run-summary', 0]))
  })

  it('outlive the process that owed the answer', async () => {
    const first = await connected()
    first.extension.call('event')
    const { id } = await first.extension.next('command')
    first.bridge.close()
    expect(first.unconfirmed).toEqual([['run-summary', 1]])

    const next = await connected({ scope: { ...SCOPE, generation: 'process-2' } })
    expect(next.unconfirmed).toEqual([['run-summary', 1]])
    await expect(next.extension.next('command')).resolves.toMatchObject({ id })
  })

  it('are only asked about when running them twice would be wrong', async () => {
    const { socket, extension, unconfirmed } = await connected()
    extension.call('event', { module: 'slow', name: 'begin', payload: {} })
    const { id } = await extension.next('command')
    extension.disconnect()
    await vi.waitFor(() => expect(unconfirmed).toEqual([['slow', 1]]))

    const again = await reconnected(socket)
    await expect(again.next('ask')).resolves.toMatchObject({ id })
    again.send({ type: 'reply', id, scope: SCOPE, ok: false, error: { code: 'unknown-command' } })
    again.call('request')
    await again.next('reply')
    expect(again.received.filter(({ type }) => type === 'command')).toEqual([])
    expect(records.unconfirmedCommands('chat-1')).toHaveLength(1)
    expect(unconfirmed.at(-1)).toEqual(['slow', 1])
  })
})

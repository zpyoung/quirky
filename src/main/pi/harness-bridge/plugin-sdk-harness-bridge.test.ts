// The plugin SDK's half of the bridge against the host's, over a real socket. Only Pi is a stand-in.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defineHarnessModule,
  harnessExtension,
  type HarnessModuleMessages
} from '@quirky/plugin-sdk/harness-bridge'
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest'
import type { z } from 'zod'
import type { RUN_SUMMARY_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import type { TOOL_SELECTION_CONTRACT } from '../../../shared/harness-bridge/tool-selection-contract'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { HarnessBridge } from './harness-bridge'
import { HarnessBridgeRecords } from './harness-bridge-records'
import { listenForHarnessExtension } from './harness-bridge-socket'
import { HOST_HARNESS_MODULES } from './host-modules'

const SESSION_FILE = '/pi/sessions/one.jsonl'
const SHARED_STATE = Symbol.for('quirky.harness-bridge.v1')
const REPORT = { toolCalls: 1, toolFailures: 0, durationMs: 1 }

let stateDirectory: string
const cleanups: (() => unknown)[] = []

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'harness-sdk-'))
})
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  delete process.env.QUIRKY_HARNESS_BRIDGE
  Reflect.deleteProperty(process, SHARED_STATE)
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

/** Pi as an extension sees it: named events, and one status per key. */
class Pi {
  private readonly listeners = new Map<string, ((event: unknown, context: unknown) => unknown)[]>()
  readonly statuses = new Map<string, string | undefined>()

  readonly on = (name: string, listener: (event: unknown, context: unknown) => unknown): void => {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
  }

  async emit(name: string, event: Record<string, unknown> = {}): Promise<void> {
    const context = {
      sessionManager: { getSessionFile: () => SESSION_FILE },
      ui: { setStatus: (key: string, text?: string) => this.statuses.set(key, text) }
    }
    for (const listener of this.listeners.get(name) ?? []) {
      await listener(event, context)
    }
  }
}

async function openHost() {
  let database = openTestJournalHostDatabase(stateDirectory)
  const on = new Set(['run-summary'])
  const records = new HarnessBridgeRecords(() => database)
  const bridge = new HarnessBridge({
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' },
    enabled: () => on,
    modules: HOST_HARNESS_MODULES,
    records,
    verifyExtension: () => true,
    onRefused: () => {},
    onAbsent: () => {},
    onUnconfirmed: () => {},
    onCommandRefused: () => {},
    log: () => {}
  })
  const socket = await listenForHarnessExtension(bridge.accept)
  cleanups.push(
    () => socket.close(),
    () => bridge.close()
  )
  bridge.sessionOpened(SESSION_FILE)
  process.env.QUIRKY_HARNESS_BRIDGE = socket.path
  return {
    bridge,
    on,
    stored: () => records.eventPayloads('chat-1', 'run-summary', 'run-finished'),
    unconfirmed: () => records.unconfirmedCommands('chat-1'),
    closeDatabase: () => database.close(),
    reopenDatabase: () => (database = openTestJournalHostDatabase(stateDirectory))
  }
}

type Bridge = Parameters<Parameters<typeof defineHarnessModule<'run-summary'>>[0]['start']>[0]

async function load(start: (bridge: Bridge) => void, reason = 'startup') {
  const pi = new Pi()
  harnessExtension([defineHarnessModule({ id: 'run-summary', start })])(pi)
  cleanups.push(() => pi.emit('session_shutdown'))
  await pi.emit('session_start', { reason })
  return pi
}

it('does nothing outside Quirky', async () => {
  const start = vi.fn()
  await load(start)
  expect(start).not.toHaveBeenCalled()
})

it('keeps the socket from the programs the agent runs', async () => {
  await openHost()
  await load(() => {})
  expect(process.env.QUIRKY_HARNESS_BRIDGE).toBeUndefined()
})

it('carries a request, a report and the command that follows it', async () => {
  const host = await openHost()
  const shown: unknown[] = []
  let first: Promise<unknown> | undefined
  await load((bridge) => {
    bridge.onConnected(() => {
      first = bridge.request('totals', {})
    })
    bridge.onCommand('show-totals', (totals) => {
      shown.push(totals)
      return { shown: true }
    })
    bridge.report('run-finished', REPORT)
  })

  await vi.waitFor(() => expect(shown).toEqual([{ runs: 1, toolCalls: 1, toolFailures: 0 }]))
  await expect(first).resolves.toEqual({ runs: 1, toolCalls: 1, toolFailures: 0 })
  await vi.waitFor(() => expect(host.unconfirmed()).toEqual([]))
  expect(host.stored()).toEqual([REPORT])
})

it('shows a report the host has not stored, and sends it until it has', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const host = await openHost()
  host.closeDatabase()
  const connected = vi.fn()
  const pi = await load((bridge) => {
    bridge.onConnected(connected)
    bridge.onCommand('show-totals', () => ({ shown: true }))
    bridge.report('run-finished', REPORT)
  })
  await vi.waitFor(() => expect(connected).toHaveBeenCalled())
  const overdue = (check: () => void) =>
    vi.waitFor(() => {
      vi.advanceTimersByTime(5_000)
      check()
    })
  await overdue(() =>
    expect(pi.statuses.get('quirky:unsaved')).toBe('Quirky hasn’t saved 1 report yet')
  )

  host.reopenDatabase()
  await overdue(() => expect(pi.statuses.get('quirky:unsaved')).toBeUndefined())
  expect(host.stored()).toEqual([REPORT])
})

it('says when a report is too large to send', async () => {
  const host = await openHost()
  const pi = await load((bridge) => {
    bridge.onConnected(() =>
      bridge.report('run-finished', Object.assign({ padding: 'x'.repeat(64 * 1024) }, REPORT))
    )
  })
  await vi.waitFor(() =>
    expect(pi.statuses.get('quirky:refused')).toBe('Quirky couldn’t save a report from run-summary')
  )
  expect(host.stored()).toEqual([])
})

it('keeps counting runs across a reload, as the host does', async () => {
  const host = await openHost()
  const before = await load(() => {})
  await before.emit('agent_start')
  host.bridge.runStarted('turn-1')
  await before.emit('session_shutdown')

  const after = await load((bridge) => {
    bridge.on('agent_settled', () => bridge.report('run-finished', REPORT))
    bridge.onCommand('show-totals', () => ({ shown: true }))
  }, 'reload')
  await after.emit('agent_start')
  host.bridge.runStarted('turn-2')
  await after.emit('agent_settled')

  await vi.waitFor(() => expect(host.stored()).toEqual([REPORT]))
  const { db } = openTestJournalHostDatabase(stateDirectory)
  expect(db.prepare('SELECT turn_id FROM journal_harness_events').get()).toMatchObject({
    turn_id: 'turn-2'
  })
})

it('keeps a failing module from reaching Pi', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await openHost()
  const pi = await load((bridge) => {
    bridge.on('agent_start', () => {
      throw new Error('a bug in the module')
    })
  })
  await expect(pi.emit('agent_start')).resolves.toBeUndefined()
})

it('stops listening to Pi for a module the host turned off', async () => {
  const host = await openHost()
  host.on.clear()
  const heard = vi.fn()
  const connected = vi.fn()
  const pi = await load((bridge) => {
    bridge.on('agent_start', heard)
    bridge.onConnected(connected)
    bridge.report('run-finished', REPORT)
  })
  await vi.waitFor(async () => {
    heard.mockClear()
    await pi.emit('agent_start')
    expect(heard).not.toHaveBeenCalled()
  })
  expect(connected).not.toHaveBeenCalled()
  expect(host.stored()).toEqual([])
})

it('follows a module being turned off and on again while the chat runs', async () => {
  const host = await openHost()
  const turnedOff = vi.fn()
  const connected = vi.fn()
  const heard = vi.fn()
  const pi = await load((bridge) => {
    bridge.onConnected(connected)
    bridge.onTurnedOff(turnedOff)
    bridge.on('agent_start', heard)
    bridge.showStatus('1 run')
  })
  await vi.waitFor(() => expect(connected).toHaveBeenCalledOnce())
  host.on.clear()
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(turnedOff).toHaveBeenCalledOnce())
  expect(pi.statuses.get('quirky:run-summary')).toBeUndefined()
  await pi.emit('agent_start')
  expect(heard).not.toHaveBeenCalled()

  host.on.add('run-summary')
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(2))
  await pi.emit('agent_start')
  expect(heard).toHaveBeenCalledOnce()
})

it('stops waiting for an answer when the caller is stopped', async () => {
  await openHost()
  const stopped = new AbortController()
  const codes: unknown[] = []
  await load((bridge) => {
    bridge.onConnected(async () => {
      const asked = bridge.request('totals', {}, { signal: stopped.signal })
      stopped.abort()
      const again = bridge.request('totals', {}, { signal: stopped.signal })
      codes.push(...(await Promise.all([asked, again].map((r) => r.catch(({ code }) => code)))))
    })
  })

  await vi.waitFor(() => expect(codes).toEqual(['cancelled', 'cancelled']))
})

it('holds the first message until the modules are set up, and only that one', async () => {
  const host = await openHost()
  let setUp = false
  const pi = await load((bridge) => {
    bridge.onConnected(async () => {
      await bridge.request('totals', {})
      setUp = true
    })
  })
  await pi.emit('before_agent_start')
  expect(setUp).toBe(true)

  host.bridge.close()
  setUp = false
  await pi.emit('before_agent_start')
  expect(setUp).toBe(false)
})

it('describes the same messages as the host’s contract', () => {
  type Sdk = HarnessModuleMessages['run-summary']
  type Host = typeof RUN_SUMMARY_CONTRACT
  expectTypeOf<Sdk['requests']['totals']['result']>().toEqualTypeOf<
    z.infer<Host['requests']['totals']['result']>
  >()
  expectTypeOf<Sdk['events']['run-finished']>().toEqualTypeOf<
    z.infer<Host['events']['run-finished']>
  >()
  expectTypeOf<Sdk['commands']['show-totals']['params']>().toEqualTypeOf<
    z.infer<Host['commands']['show-totals']['params']>
  >()

  type Selection = HarnessModuleMessages['tool-selection']
  type HostSelection = typeof TOOL_SELECTION_CONTRACT
  type Asked<Name extends keyof HostSelection['requests']> = z.infer<
    HostSelection['requests'][Name]['params']
  >
  type Answered<Name extends keyof HostSelection['requests']> = z.infer<
    HostSelection['requests'][Name]['result']
  >
  expectTypeOf<Selection['requests']['plan']['params']>().toEqualTypeOf<Asked<'plan'>>()
  expectTypeOf<Selection['requests']['plan']['result']>().toEqualTypeOf<Answered<'plan'>>()
  expectTypeOf<Selection['requests']['find']['params']>().toEqualTypeOf<Asked<'find'>>()
  expectTypeOf<Selection['requests']['find']['result']>().toEqualTypeOf<Answered<'find'>>()
  expectTypeOf<Selection['requests']['invoke']['params']>().toEqualTypeOf<Asked<'invoke'>>()
  expectTypeOf<Selection['requests']['invoke']['result']>().toEqualTypeOf<Answered<'invoke'>>()
  expectTypeOf<Selection['events']['chosen']>().toEqualTypeOf<
    z.infer<HostSelection['events']['chosen']>
  >()
})

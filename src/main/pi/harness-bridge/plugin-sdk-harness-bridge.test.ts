// The plugin SDK's half of the bridge against the host's, over a real socket. Only Pi is a stand-in.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defineHarnessModule,
  harnessExtension,
  type HarnessModuleBridge,
  type HarnessModuleMessages
} from '@quirky/plugin-sdk/harness-bridge'
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest'
import type { z } from 'zod'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import type {
  CHECK_CORRECTION_CONTRACT,
  CHECK_PLAN_CONTRACT,
  PINNED_CONTEXT_CONTRACT,
  PRESENT_CONTRACT,
  RUN_SUMMARY_CONTRACT
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { EDIT_VERSIONS_CONTRACT } from '../../../shared/harness-bridge/edit-versions-contract'
import type { LANGUAGE_TOOLS_CONTRACT } from '../../../shared/harness-bridge/language-tools-contract'
import type { SHORTER_OUTPUT_CONTRACT } from '../../../shared/harness-bridge/shorter-output-contract'
import type { PROJECT_KNOWLEDGE_CONTRACT } from '../../../shared/harness-bridge/project-knowledge-contract'
import type { TOOL_SELECTION_CONTRACT } from '../../../shared/harness-bridge/tool-selection-contract'
import type { TRAJECTORY_CONTRACT } from '../../../shared/harness-bridge/trajectory-module-contract'
import type { HarnessModuleSettings } from '../../../shared/harness-bridge/card-mode'
import {
  createTrackedJournalOpener,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { createReportAnswers } from '../../native-chat/agent-session-wire/structured-agent-session-report-answers'
import { createReportViews } from '../../native-chat/agent-session-wire/structured-agent-session-report-views'
import { HarnessBridge } from './harness-bridge'
import { HarnessBridgeRecords } from './harness-bridge-records'
import { listenForHarnessExtension } from './harness-bridge-socket'
import { runSummary } from './host-modules'
import { present } from './present-module'

const SESSION_FILE = '/pi/sessions/one.jsonl'
const SHARED_STATE = Symbol.for('quirky.harness-bridge.v1')
const REPORT = { toolCalls: 1, toolFailures: 0, durationMs: 1 }

const journals = createTrackedJournalOpener()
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
  await journals.closeAll()
  rmSync(stateDirectory, { recursive: true, force: true })
})

type PiTool = {
  name: string
  description?: string
  execute?(
    toolCallId: string,
    params: unknown,
    signal: undefined,
    onUpdate: undefined,
    context: unknown
  ): Promise<{ content: { text: string }[]; details: unknown; isError?: boolean }>
}

/** Pi as an extension sees it: named events, one status per key, and the tools of the model. */
class Pi {
  private readonly tools = new Map<string, PiTool>()
  private active: string[] = []
  private readonly listeners = new Map<string, ((event: unknown, context: unknown) => unknown)[]>()
  readonly statuses = new Map<string, string | undefined>()

  readonly on = (name: string, listener: (event: unknown, context: unknown) => unknown): void => {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
  }

  readonly registerTool = (tool: PiTool): void => {
    // One that is there already is replaced, and stays as active as it was.
    if (!this.tools.has(tool.name)) {
      this.active.push(tool.name)
    }
    this.tools.set(tool.name, tool)
  }
  readonly getAllTools = () => [...this.tools.values()]
  readonly getActiveTools = () => [...this.active]
  readonly setActiveTools = (names: string[]): void => {
    this.active = names
  }

  readonly branch: Record<string, unknown>[] = []
  private readonly context = {
    cwd: '/work',
    model: { contextWindow: 1000 },
    getContextUsage: () => ({ tokens: 12.4 }),
    sessionManager: {
      getSessionFile: () => SESSION_FILE,
      getBranch: () => this.branch
    },
    ui: { setStatus: (key: string, text?: string) => this.statuses.set(key, text) }
  }

  /** The last handler's answer, as Pi takes it. */
  async emit(name: string, event: Record<string, unknown> = {}): Promise<unknown> {
    let answer: unknown
    for (const listener of this.listeners.get(name) ?? []) {
      answer = await listener(event, this.context)
    }
    return answer
  }

  call(name: string, toolCallId: string, params: unknown) {
    const execute = this.tools.get(name)?.execute
    if (!execute) {
      throw new Error(`no tool ${name}`)
    }
    return execute(toolCallId, params, undefined, undefined, this.context)
  }
}

async function openHost(modules = ['run-summary']) {
  let database = openTestJournalHostDatabase(stateDirectory)
  const on = new Set(modules)
  const settings: HarnessModuleSettings = { present: { cards: 'on-request' } }
  const journal = await journals.open({
    identity: {
      sessionId: 'chat-1',
      workspaceId: 'folder-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory,
    now: () => 1,
    mintEpoch: () => 'epoch-1'
  })
  const records = new HarnessBridgeRecords(() => database)
  const bridge = new HarnessBridge({
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' },
    enabled: () => on,
    settings: () => structuredClone(settings),
    modules: [runSummary, present],
    records,
    views: () => ({
      ...createReportViews({ fence: () => 1, canWrite: () => true, journal: async () => journal }),
      ...createReportAnswers({
        takesAnswers: () => false,
        record: () => null,
        journal: async () => journal
      }),
      cards: {
        show: async () => null,
        find: async () => null,
        beside: (_call, show) => show([]),
        accessChanged: () => {}
      }
    }),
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
    settings,
    shown: () => journal.snapshot().items.map(({ body }) => body.kind),
    stored: () => records.eventPayloads('chat-1', 'run-summary', 'run-finished'),
    unconfirmed: () => records.unconfirmedCommands('chat-1'),
    closeDatabase: () => database.close(),
    reopenDatabase: () => (database = openTestJournalHostDatabase(stateDirectory))
  }
}

async function open(pi: Pi, extension: (pi: unknown) => void, reason = 'startup') {
  extension(pi)
  cleanups.push(() => pi.emit('session_shutdown'))
  await pi.emit('session_start', { reason })
  return pi
}

const load = (start: (bridge: HarnessModuleBridge<'run-summary'>) => void, reason?: string) =>
  open(new Pi(), harnessExtension([defineHarnessModule({ id: 'run-summary', start })]), reason)

const SAMPLE = {
  title: 'Bundle size',
  summary: 'One package grew.',
  sections: [{ table: { columns: ['Package'], rows: [['zxcvbn']] } }]
}

/** An extension whose one tool publishes the report it is called with. */
function loadTool(pi = new Pi(), isUseful?: () => boolean) {
  const nameTaken = vi.fn()
  const start = (bridge: HarnessModuleBridge<'present'>): void =>
    bridge.offerTool({
      name: 'present',
      label: 'Present',
      description: 'Shows a report.',
      parameters: { type: 'object' },
      onNameTaken: nameTaken,
      ...(isUseful ? { isUseful, isOptional: true } : {}),
      execute: async (report, { toolCallId, earlierCalls }) => ({
        text: earlierCalls()
          .map(({ toolCallId: id, isInContext }) => (isInContext ? id : `${id} compacted`))
          .join(', '),
        details: await bridge.request('publish', { callId: toolCallId, report })
      })
    })
  const extension = harnessExtension([defineHarnessModule({ id: 'present', start })])
  return open(pi, extension).then(() => ({ pi, nameTaken }))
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

it('answers a Pi hook only while the module is on, and never with a failure', async () => {
  const host = await openHost()
  let connected = false
  let fail = false
  const pi = await load((bridge) => {
    bridge.onConnected(() => {
      connected = true
    })
    bridge.hook('context', ({ messages }, run) => {
      if (fail) {
        throw new Error('broken')
      }
      return { messages: [run, ...messages] }
    })
  })
  await vi.waitFor(() => expect(connected).toBe(true))
  await expect(pi.emit('context', { messages: [] })).resolves.toEqual({
    messages: [
      {
        workspace: '/work',
        windowTokens: 1000,
        conversationTokens: 12,
        messageWaiting: expect.any(Function)
      }
    ]
  })

  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  fail = true
  await expect(pi.emit('context', { messages: [] })).resolves.toBeUndefined()
  errors.mockRestore()

  fail = false
  host.on.clear()
  host.bridge.modulesChanged()
  await vi.waitFor(async () => expect(await pi.emit('context', { messages: [] })).toBeUndefined())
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
  let showLate = () => {}
  const pi = await load((bridge) => {
    bridge.onConnected(connected)
    bridge.onTurnedOff(turnedOff)
    bridge.on('agent_start', heard)
    bridge.showStatus('1 run')
    showLate = () => bridge.showStatus('an answer that came late')
  })
  await vi.waitFor(() => expect(connected).toHaveBeenCalledOnce())
  host.on.clear()
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(turnedOff).toHaveBeenCalledOnce())
  showLate()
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

it('holds a message three seconds for all modules together, not for each', async () => {
  await openHost(['run-summary', 'present'])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const never = () => new Promise<void>(() => {})
  const start = (bridge: Pick<HarnessModuleBridge<'run-summary'>, 'on' | 'onConnected'>) => {
    bridge.onConnected(never)
    bridge.on('before_agent_start', never)
  }
  const pi = await open(
    new Pi(),
    harnessExtension([
      defineHarnessModule({ id: 'run-summary', start }),
      defineHarnessModule({ id: 'present', start })
    ])
  )
  let held = true
  const message = pi.emit('before_agent_start').then(() => (held = false))
  await vi.advanceTimersByTimeAsync(2_900)
  expect(held).toBe(true)
  await vi.advanceTimersByTimeAsync(200)
  expect(held).toBe(false)
  await message
})

it('gives the model a tool before its first run, whose report shows once per call', async () => {
  const host = await openHost(['present'])
  const { pi } = await loadTool()
  await pi.emit('before_agent_start')
  expect(pi.getActiveTools()).toEqual(['present'])

  host.bridge.toolStarted('call-1')
  const first = await pi.call('present', 'call-1', SAMPLE)
  const again = await pi.call('present', 'call-1', SAMPLE)
  expect(first.details).toMatchObject({
    status: 'shown',
    receipt: { session: 'chat-1', version: 1, template: 'report.v1' }
  })
  expect(again.details).toEqual(first.details)
  expect(host.shown()).toEqual(['message', 'visual'])
})

it('tells a tool which of its calls came before, and which of those a compaction dropped', async () => {
  const host = await openHost(['present'])
  const { pi } = await loadTool()
  await pi.emit('before_agent_start')
  const message = (role: string, content: unknown) => ({
    type: 'message',
    id: `entry-${pi.branch.length + 1}`,
    message: { role, content }
  })
  const calls = (...ids: string[]) =>
    message(
      'assistant',
      ids.map((id) => ({ type: 'toolCall', id, name: id.split('-')[0], arguments: {} }))
    )
  const earlierThan = async (id: string) => {
    pi.branch.push(calls(id))
    host.bridge.toolStarted(id)
    const { content } = await pi.call('present', id, SAMPLE)
    return content[0]?.text
  }
  pi.branch.push(message('user', 'Show it'))
  pi.branch.push(calls('present-1', 'bash-1'))
  expect(await earlierThan('present-2')).toBe('present-1')
  pi.branch.push({ type: 'compaction', id: 'entry-4', firstKeptEntryId: 'entry-3' })
  expect(await earlierThan('present-3')).toBe('present-1 compacted, present-2')
  pi.branch.push({ type: 'compaction', id: 'entry-6', firstKeptEntryId: 'gone' })
  expect(await earlierThan('present-4')).toBe(
    'present-1 compacted, present-2 compacted, present-3 compacted'
  )
})

it('leaves the name to a tool that is there when the first run starts', async () => {
  const host = await openHost(['present'])
  const { pi, nameTaken } = await loadTool()
  const theirs = { name: 'present' }
  pi.registerTool(theirs)
  await pi.emit('before_agent_start')
  await pi.emit('before_agent_start')

  expect(nameTaken).toHaveBeenCalledOnce()
  expect(pi.getAllTools()).toEqual([theirs])
  host.on.clear()
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(pi.statuses.has('quirky:present')).toBe(true))
  expect(pi.getActiveTools()).toEqual(['present'])
})

it('takes the tool away with its module, and leaves the others', async () => {
  const host = await openHost(['present'])
  const pi = new Pi()
  pi.registerTool({ name: 'bash' })
  await loadTool(pi)
  await pi.emit('before_agent_start')
  expect(pi.getActiveTools()).toEqual(['bash', 'present'])

  host.on.clear()
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(pi.getActiveTools()).toEqual(['bash']))
  host.on.add('present')
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(pi.getActiveTools()).toEqual(['bash', 'present']))
})

it('gives the model a tool only from a run that starts while it is useful', async () => {
  await openHost(['present'])
  let useful = false
  const { pi } = await loadTool(new Pi(), () => useful)
  await pi.emit('before_agent_start')
  expect(pi.getAllTools()).toEqual([])
  useful = true
  await pi.emit('before_agent_start')
  expect(pi.getActiveTools()).toEqual(['present'])
  expect(Object.keys(pi.getAllTools()[0] ?? {})).not.toContain('isUseful')
  useful = false
  await pi.emit('before_agent_start')
  expect(pi.getActiveTools()).toEqual([])
})

it('names the tool that asks a plugin’s tool, while the model has it', async () => {
  await openHost(['present'])
  let useful = false
  const covering: (string | null)[] = []
  const start = (bridge: HarnessModuleBridge<'present'>): void => {
    bridge.offerTool({
      name: 'present',
      label: 'Present',
      description: 'Shows a report.',
      parameters: { type: 'object' },
      covers: ['quirky__reports__show'],
      isUseful: () => useful,
      onNameTaken: () => {},
      execute: async () => ({ text: '', details: null })
    })
    bridge.on('agent_settled', () => {
      covering.push(...['quirky__reports__show', 'present'].map(bridge.coveringTool))
    })
  }
  const pi = new Pi()
  await open(pi, harnessExtension([defineHarnessModule({ id: 'present', start })]))
  for (useful of [false, true]) {
    await pi.emit('before_agent_start')
    await pi.emit('agent_settled')
  }
  expect(covering).toEqual([null, null, 'present', null])
  expect(Object.keys(pi.getAllTools()[0] ?? {})).not.toContain('covers')
})

it('follows how the person sets a module, in what its tool says and in whether a task may hold it back', async () => {
  const host = await openHost(['present'])
  const pi = new Pi()
  const connected = vi.fn()
  let optional = (): string[] => []
  const start = (bridge: HarnessModuleBridge<'present'>): void => {
    const mode = () => bridge.settings()?.cards ?? 'unset'
    optional = () => bridge.optionalTools()
    expect(mode()).toBe('unset')
    bridge.onConnected(connected)
    bridge.offerTool({
      name: 'present',
      label: 'Present',
      description: () => `Reports are ${mode()}.`,
      parameters: { type: 'object' },
      isUseful: () => mode() !== 'text',
      isOptional: () => mode() === 'on-request',
      onNameTaken: () => {},
      execute: async () => ({ text: 'shown', details: null })
    })
  }
  const set = (cards: HarnessModuleSettings['present']['cards']): void => {
    host.settings.present.cards = cards
    host.bridge.modulesChanged()
  }
  const described = () => pi.getAllTools().map(({ description }) => description)
  await open(pi, harnessExtension([defineHarnessModule({ id: 'present', start })]))
  await pi.emit('before_agent_start')
  expect([described(), optional()]).toEqual([['Reports are on-request.'], ['present']])

  set('automatic')
  await vi.waitFor(() => expect(described()).toEqual(['Reports are automatic.']))
  expect([pi.getActiveTools(), optional()]).toEqual([['present'], []])

  set('text')
  await vi.waitFor(() => expect(pi.getActiveTools()).toEqual([]))
  set('on-request')
  await vi.waitFor(() => expect(described()).toEqual(['Reports are on-request.']))
  await pi.emit('before_agent_start')
  expect(pi.getActiveTools()).toEqual(['present'])
  // Its module was never off, so nothing told it that it is connected again.
  expect(connected).toHaveBeenCalledOnce()
})

it('keeps the tool as its module is when Pi goes back to where it wasn’t', async () => {
  const host = await openHost(['present'])
  const pi = new Pi()
  pi.registerTool({ name: 'bash' })
  await loadTool(pi)
  await pi.emit('before_agent_start')
  pi.setActiveTools(['bash'])
  await pi.emit('session_tree')
  expect(pi.getActiveTools()).toEqual(['bash', 'present'])

  host.on.clear()
  host.bridge.modulesChanged()
  await vi.waitFor(() => expect(pi.getActiveTools()).toEqual(['bash']))
  pi.setActiveTools(['bash', 'present'])
  await pi.emit('session_tree')
  expect(pi.getActiveTools()).toEqual(['bash'])
})

it('never adds the tool of a module that is off', async () => {
  await openHost([])
  const { pi } = await loadTool()
  await pi.emit('before_agent_start')
  expect(pi.getAllTools()).toEqual([])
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
  type SdkChecks = HarnessModuleMessages['check-plan']
  type HostChecks = typeof CHECK_PLAN_CONTRACT
  expectTypeOf<SdkChecks['requests']['checklist']['result']>().toEqualTypeOf<
    z.infer<HostChecks['requests']['checklist']['result']>
  >()
  expectTypeOf<SdkChecks['events']['tests-linked']>().toEqualTypeOf<
    z.infer<HostChecks['events']['tests-linked']>
  >()
  type SdkCorrections = HarnessModuleMessages['check-correction']
  type HostCorrections = typeof CHECK_CORRECTION_CONTRACT
  expectTypeOf<SdkCorrections['requests']['decide']['params']>().toEqualTypeOf<
    z.infer<HostCorrections['requests']['decide']['params']>
  >()
  expectTypeOf<SdkCorrections['requests']['decide']['result']>().toEqualTypeOf<
    z.infer<HostCorrections['requests']['decide']['result']>
  >()
  expectTypeOf<SdkCorrections['events']['progress']>().toEqualTypeOf<
    z.infer<HostCorrections['events']['progress']>
  >()
  type Traces = HarnessModuleMessages['trajectory']['requests']
  type HostTraces = (typeof TRAJECTORY_CONTRACT)['requests']
  expectTypeOf<Traces['collection']['result']>().toEqualTypeOf<
    z.infer<HostTraces['collection']['result']>
  >()
  expectTypeOf<Traces['capture']['params']>().toEqualTypeOf<
    z.infer<HostTraces['capture']['params']>
  >()
  expectTypeOf<Traces['capture']['result']>().toEqualTypeOf<
    z.infer<HostTraces['capture']['result']>
  >()
  type SdkContext = HarnessModuleMessages['pinned-context']
  type HostContext = typeof PINNED_CONTEXT_CONTRACT
  expectTypeOf<SdkContext['requests']['effective']['params']>().toEqualTypeOf<
    z.infer<HostContext['requests']['effective']['params']>
  >()
  expectTypeOf<SdkContext['requests']['effective']['result']>().toEqualTypeOf<
    z.infer<HostContext['requests']['effective']['result']>
  >()
  expectTypeOf<SdkContext['events']['request-sent']>().toEqualTypeOf<
    z.infer<HostContext['events']['request-sent']>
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

  type SdkPresent = HarnessModuleMessages['present']['requests']
  type HostPresent = (typeof PRESENT_CONTRACT)['requests']
  expectTypeOf<SdkPresent['publish']['params']>().toEqualTypeOf<
    z.infer<HostPresent['publish']['params']>
  >()
  expectTypeOf<SdkPresent['publish']['result']>().toEqualTypeOf<
    z.infer<HostPresent['publish']['result']>
  >()
  expectTypeOf<SdkPresent['receipt']['result']>().toEqualTypeOf<
    z.infer<HostPresent['receipt']['result']>
  >()
  expectTypeOf<SdkPresent['answer']>().toEqualTypeOf<{
    params: z.infer<HostPresent['answer']['params']>
    result: z.infer<HostPresent['answer']['result']>
  }>()

  type SdkEdits = HarnessModuleMessages['edit-versions']['requests']
  type HostEdits = (typeof EDIT_VERSIONS_CONTRACT)['requests']
  expectTypeOf<SdkEdits>().toEqualTypeOf<{
    before: {
      params: z.infer<HostEdits['before']['params']>
      result: z.infer<HostEdits['before']['result']>
    }
    after: {
      params: z.infer<HostEdits['after']['params']>
      result: z.infer<HostEdits['after']['result']>
    }
  }>()

  type SdkCode = HarnessModuleMessages['language-tools']['requests']
  type HostCode = (typeof LANGUAGE_TOOLS_CONTRACT)['requests']
  expectTypeOf<SdkCode['useful']['result']>().toEqualTypeOf<z.infer<HostCode['useful']['result']>>()
  expectTypeOf<SdkCode['before-edit']>().toEqualTypeOf<{
    params: z.infer<HostCode['before-edit']['params']>
    result: z.infer<HostCode['before-edit']['result']>
  }>()
  expectTypeOf<SdkCode['ask']['params']>().toEqualTypeOf<z.infer<HostCode['ask']['params']>>()
  // `branded` sees through the parts the SDK's types are put together from.
  expectTypeOf<SdkCode['ask']['result']>().branded.toEqualTypeOf<
    z.infer<HostCode['ask']['result']>
  >()
  expectTypeOf<SdkCode['check']['params']>().toEqualTypeOf<z.infer<HostCode['check']['params']>>()
  expectTypeOf<SdkCode['check']['result']>().branded.toEqualTypeOf<
    z.infer<HostCode['check']['result']>
  >()

  type SdkShorter = HarnessModuleMessages['shorter-output']
  type HostShorter = typeof SHORTER_OUTPUT_CONTRACT
  type HostAsks = HostShorter['requests']
  expectTypeOf<SdkShorter['requests']['terms']['result']>().toEqualTypeOf<
    z.infer<HostAsks['terms']['result']>
  >()
  expectTypeOf<SdkShorter['requests']['keep']['params']>().toEqualTypeOf<
    z.infer<HostAsks['keep']['params']>
  >()
  expectTypeOf<SdkShorter['requests']['keep']['result']>().toEqualTypeOf<
    z.infer<HostAsks['keep']['result']>
  >()
  expectTypeOf<SdkShorter['requests']['recall']['params']>().toEqualTypeOf<
    z.infer<HostAsks['recall']['params']>
  >()
  expectTypeOf<SdkShorter['requests']['recall']['result']>().toEqualTypeOf<
    z.infer<HostAsks['recall']['result']>
  >()
  expectTypeOf<SdkShorter['events']['request-shortened']>().toEqualTypeOf<
    z.infer<HostShorter['events']['request-shortened']>
  >()

  type SdkKnowledge = HarnessModuleMessages['project-knowledge']
  type HostKnowledge = typeof PROJECT_KNOWLEDGE_CONTRACT
  expectTypeOf<SdkKnowledge['requests']['propose']['params']>().toExtend<
    z.input<HostKnowledge['requests']['propose']['params']>
  >()
  expectTypeOf<SdkKnowledge['requests']['propose']['result']>().toEqualTypeOf<
    z.infer<HostKnowledge['requests']['propose']['result']>
  >()
  expectTypeOf<SdkKnowledge['requests']['report-conflict']['params']>().toEqualTypeOf<
    z.infer<HostKnowledge['requests']['report-conflict']['params']>
  >()
  expectTypeOf<SdkKnowledge['requests']['report-conflict']['result']>().toEqualTypeOf<
    z.infer<HostKnowledge['requests']['report-conflict']['result']>
  >()
  expectTypeOf<SdkKnowledge['commands']['show-waiting']['params']>().toEqualTypeOf<
    z.infer<HostKnowledge['commands']['show-waiting']['params']>
  >()
  expectTypeOf<SdkKnowledge['events']['focus']>().toEqualTypeOf<
    z.infer<HostKnowledge['events']['focus']>
  >()
})

it('keeps a module’s object across a reload', async () => {
  await openHost()
  const seen: object[] = []
  const keep = (bridge: HarnessModuleBridge<'run-summary'>) => {
    seen.push(bridge.keep(() => ({})))
  }
  const before = await load(keep)
  await before.emit('session_shutdown')
  await load(keep, 'reload')
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe(seen[0])
})

// The extension's own half of trajectory capture: what it makes of Pi's hooks, and how it behaves
// while Quirky is slow, away or not allowed to collect. Only Pi and Quirky's answers are stand-ins.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  HarnessBridgeError,
  type HarnessModuleBridge,
  type PiHookContext,
  type PiHookEvents,
  type TrajectoryFact
} from '@quirky/plugin-sdk/harness-bridge'
import { trajectoryKeyDigest } from '@quirky/plugin-sdk/trajectory-fingerprint'
import { trajectory } from '../../../../plugins/pi-bolt/src/extension/trajectory'
import { trajectoryFactSchema } from '../../../shared/harness-bridge/trajectory-module-contract'

type Bridge = HarnessModuleBridge<'trajectory'>
type Batch = { epoch: string; key: string; lost: number; facts: TrajectoryFact[] }
type Entry = { id: string; parentId: string | null }

const SECRET = 'zebra-quartz'
const OPEN = { open: true as const, fingerprintKey: 'a-project-key-of-at-least-32-characters' }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** The extension's module over a Pi whose hooks the test fires. */
function moduleOver(
  collection: () => Promise<typeof OPEN | { open: false }>,
  keptBefore?: object,
  editSource = 'builtin'
) {
  const listeners = new Map<string, (event: never, context: PiHookContext) => void>()
  const batches: Batch[] = []
  const shown: (string | null)[] = []
  const entries: Entry[] = []
  const signals: { signal?: AbortSignal } = {}
  let leaf: string | null = null
  let runs = 0
  let connected: () => unknown = () => {}
  let turnedOff = () => {}
  let kept: unknown = keptBefore
  let stale = false
  let deliver = async (batch: Batch): Promise<{ open: true; lost: number } | { open: false }> => ({
    open: true,
    lost: batch.lost
  })
  const requests: string[] = []
  const bridge = {
    on: (name: string, listener: (event: never, context: PiHookContext) => void) =>
      listeners.set(name, listener),
    runs: () => runs,
    toolNames: () => {
      if (stale) {
        throw new Error('This extension ctx is stale after a reload')
      }
      return ['bash', 'Agent', 'get_subagent_result']
    },
    tools: {
      getAllTools: () => [{ name: 'edit', sourceInfo: { source: editSource, path: '' } }]
    },
    keep: (create: () => unknown) => (kept ??= create()),
    onConnected: (listener: () => unknown) => (connected = listener),
    onTurnedOff: (listener: () => void) => (turnedOff = listener),
    onCommand: () => {},
    report: () => {
      throw new Error('a report is stored before anyone may refuse it')
    },
    showStatus: (text: string | null) => shown.push(text),
    request: async (name: string, params: Batch) => {
      requests.push(name)
      if (name === 'collection') {
        return collection()
      }
      batches.push(structuredClone(params))
      return deliver(params)
    }
  }
  // SAFETY: the stand-in answers both of the module's requests, which its generic type can't show.
  trajectory.start(bridge as unknown as Bridge)

  const fire = <Name extends keyof PiHookEvents>(name: Name, event: PiHookEvents[Name]) => {
    const context: PiHookContext = {
      ...signals,
      cwd: '/work/project',
      sessionManager: {
        getLeafId: () => leaf,
        getEntry: (id) => entries.find((entry) => entry.id === id),
        getEntries: () => entries
      }
    }
    // SAFETY: each listener was registered under the name whose event it gets here.
    listeners.get(name)?.(event as never, context)
  }
  const entry = (id: string, parentId = leaf) => {
    entries.push({ id, parentId })
    leaf = id
  }
  const assistant = (stopReason: string, more: object = {}) => ({
    message: { role: 'assistant', stopReason, model: 'standin-1', provider: 'standin', ...more }
  })
  return {
    batches,
    shown,
    requests,
    signals,
    fire,
    entry,
    connect: async () => {
      await connected()
    },
    turnOff: () => turnedOff(),
    /** Pi loads the extension again in the same process; what it handed out before is dead. */
    reload: () => {
      stale = true
      return moduleOver(collection, Object(kept))
    },
    moveTo: (id: string) => (leaf = id),
    answerWith: (next: typeof deliver) => (deliver = next),
    startRun: () => {
      runs += 1
      fire('agent_start', {})
    },
    /** One request and its saved reply. */
    answer: (id: string, stopReason = 'toolUse', more: object = {}) => {
      fire('message_start', assistant('stop', more))
      fire('message_end', assistant(stopReason, more))
      entry(id)
    },
    settle: (aborted = false) => fire('agent_settled', { aborted }),
    flush: () => vi.advanceTimersByTimeAsync(100),
    facts: () => batches.flatMap(({ facts }) => facts)
  }
}

async function collecting() {
  const pi = moduleOver(async () => OPEN)
  pi.entry('user-1')
  await pi.connect()
  pi.startRun()
  return pi
}

const call = (toolCallId: string, toolName = 'bash') => ({ toolCallId, toolName })
const failed = (toolCallId: string, text: string, more: object = {}) => ({
  ...call(toolCallId),
  isError: true,
  result: { content: [{ type: 'text', text }] },
  ...more
})
const bodies = (facts: readonly TrajectoryFact[], type: string) =>
  facts.flatMap(({ body }) => (body.type === type ? [body] : []))

describe('while collection is not allowed', () => {
  it('observes and sends nothing, and says so', async () => {
    const pi = moduleOver(async () => ({ open: false }))
    await pi.connect()
    pi.startRun()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', { ...call('call-1'), args: { command: SECRET } })
    pi.fire('tool_execution_end', { ...call('call-1'), isError: false, durationMs: 1 })
    pi.settle()
    await vi.runAllTimersAsync()
    expect(new Set(pi.requests)).toEqual(new Set(['collection']))
    expect(pi.shown.at(-1)).toBe('Activity trace: Quirky isn’t collecting')
  })

  it('forgets what it held once permission is withdrawn', async () => {
    let allowed = true
    const pi = moduleOver(async () => (allowed ? OPEN : { open: false }))
    await pi.connect()
    pi.startRun()
    allowed = false
    pi.answerWith(async () => ({ open: false }))
    pi.answer('reply-1')
    await pi.flush()
    const sent = pi.batches.length
    pi.answer('reply-2')
    pi.settle()
    await vi.runAllTimersAsync()
    expect(pi.batches).toHaveLength(sent)
  })

  it('calls a turn partial when permission came in the middle of it', async () => {
    let allowed = false
    const pi = moduleOver(async () => (allowed ? OPEN : { open: false }))
    pi.entry('user-1')
    await pi.connect()
    pi.startRun()
    pi.answer('reply-1')
    allowed = true
    await pi.connect()
    pi.fire('tool_execution_end', { ...call('call-1'), isError: false, durationMs: 1 })
    pi.settle()
    await pi.flush()
    const settlement = pi.facts().find(({ body }) => body.type === 'settlement')
    expect(settlement?.missing).toEqual(['capture_started_late'])
    expect(settlement?.body.outcome).toEqual({ unknown: 'capture_started_late' })
  })
})

describe('what leaves the extension', () => {
  it('holds no input, output, path or error text, and fits the contract', async () => {
    const pi = await collecting()
    const usage = { input: 3, output: 2, cacheRead: 4, cacheWrite: 1, cost: { total: 0.25 } }
    pi.answer('reply-1', 'toolUse', { usage, content: [{ type: 'text', text: SECRET }] })
    pi.fire('tool_execution_start', { ...call('call-1'), args: { command: SECRET } })
    pi.fire(
      'tool_execution_end',
      failed('call-1', `${SECRET}\n\nCommand exited with code 2`, { durationMs: 7 })
    )
    pi.fire('tool_execution_start', { ...call(`/tmp/${SECRET}`, `${SECRET} tool`), args: {} })
    pi.fire('tool_execution_end', {
      ...failed(`/tmp/${SECRET}`, SECRET),
      toolName: `${SECRET} tool`
    })
    pi.settle()
    await pi.flush()
    expect(pi.facts().length).toBeGreaterThan(5)
    expect(JSON.stringify(pi.batches)).not.toContain(SECRET)
    for (const fact of pi.facts()) {
      expect(trajectoryFactSchema.safeParse(fact).error).toBeUndefined()
    }
    expect(bodies(pi.facts(), 'usage').at(-1)).toMatchObject({
      tokens: {
        input: 8,
        output: 2,
        cacheRead: 4,
        cacheWrite: 1,
        reasoning: { unknown: 'not_reported' }
      },
      cost: { currency: 'USD', micros: '250000', quality: 'estimated' }
    })
  })

  it.each([
    ['blocked', failed('call-1', SECRET), 'failure'],
    ['invalid_input', failed('call-1', 'Validation failed for tool "bash":'), 'failure'],
    [
      'invalid_input',
      failed('call-1', 'Tool call "bash" was not executed: the response hit the limit'),
      'failure'
    ],
    ['nonzero_exit', failed('call-1', 'Command exited with code 3', { durationMs: 1 }), 'failure'],
    [
      'timeout',
      failed('call-1', 'Command timed out after 1 seconds', { durationMs: 1 }),
      'timeout'
    ],
    [
      'nonzero_exit',
      failed('call-1', 'Command timed out after 30 seconds\n\nCommand exited with code 1', {
        durationMs: 1
      }),
      'failure'
    ],
    [
      'other',
      failed('call-1', `Command timed out after 30 seconds\nENOENT: ${SECRET}`, { durationMs: 1 }),
      'failure'
    ],
    [
      'not_found',
      failed('call-1', `Could not edit file: ${SECRET}. Error code: ENOENT.`, { durationMs: 1 }),
      'failure'
    ],
    ['not_found', failed('call-1', 'ENOENT: no such file', { durationMs: 1 }), 'failure'],
    ['permission_denied', failed('call-1', 'EACCES: denied', { durationMs: 1 }), 'failure'],
    ['other', failed('call-1', SECRET, { durationMs: 1 }), 'failure']
  ])('sorts a failed call as %s', async (errorClass, event, outcome) => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1'))
    pi.fire('tool_execution_end', event)
    await pi.flush()
    const end = pi.facts().find(({ body }) => body.phase === 'ended')
    expect([end?.tool?.errorClass, end?.body.outcome]).toEqual([errorClass, outcome])
    expect(bodies(pi.facts(), 'intervention')).toHaveLength(errorClass === 'blocked' ? 1 : 0)
  })

  it.each([
    ['none for a refused call', failed('call-1', SECRET), []],
    [
      'one for a call that ran',
      {
        ...call('call-1'),
        isError: false,
        durationMs: 1,
        result: { details: { status: 'error' } }
      },
      ['started', 'ended']
    ]
  ])('reports a child only when its call ran: %s', async (_name, event, phases) => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1', 'Agent'))
    pi.fire('tool_execution_end', { ...event, toolName: 'Agent' })
    await pi.flush()
    expect(bodies(pi.facts(), 'child').map(({ phase }) => phase)).toEqual(phases)
  })

  it('reports a child while it still runs, once its call shows progress', async () => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1', 'Agent'))
    pi.fire('tool_execution_update', call('call-1', 'Agent'))
    pi.fire('tool_execution_update', call('call-1', 'Agent'))
    await pi.flush()
    expect(bodies(pi.facts(), 'child').map(({ phase }) => phase)).toEqual(['started'])
  })
})

describe('what stood in a request', () => {
  const REQUEST = z.object({
    request: z.object({
      segments: z.array(
        z.object({ part: z.string(), fingerprint: z.string(), loose: z.string().optional() })
      ),
      shared: z.unknown()
    })
  })
  const TOOLS = [{ name: 'read' }, { name: 'bash' }]
  const said = (...texts: string[]) => texts.map((text) => ({ role: 'user', content: text }))
  const payload = (time: string, tools: object[], messages: object[]) => ({
    system: `${SECRET}. It is ${time}.`,
    tools,
    messages
  })
  /** Two requests, the second with a later time, turned tools and one more message. */
  const requested = async (collection: Parameters<typeof moduleOver>[0]) => {
    const pi = moduleOver(collection)
    pi.entry('user-1')
    await pi.connect()
    pi.startRun()
    const usage = { input: 3, output: 2, cacheRead: 4, cacheWrite: 1 }
    for (const [id, sent] of [
      ['reply-1', payload('2026-12-25 10:00', TOOLS, said(SECRET))],
      ['reply-2', payload('2026-12-25 10:05', TOOLS.toReversed(), said(SECRET, 'more'))]
    ] as const) {
      pi.fire('context', { messages: sent.messages })
      pi.fire('before_provider_request', { payload: sent })
      pi.answer(id, 'stop', { usage })
    }
    await pi.flush()
    return pi
  }

  it('is told in fingerprints that show what changed and what stayed, and in no text', async () => {
    const pi = await requested(async () => ({ ...OPEN, contextVersion: 1 }))
    const [first, second, ...more] = bodies(pi.facts(), 'usage').flatMap(({ context }) =>
      context === undefined ? [] : [REQUEST.parse(context).request]
    )
    expect(more).toEqual([])
    const parts = ['tools', 'system', 'conversation'].map((part) =>
      [first, second].map((request) => request?.segments.find((segment) => segment.part === part))
    )
    for (const [before, now] of parts) {
      expect(now?.fingerprint).not.toBe(before?.fingerprint)
    }
    // The same tools in another order, and the same instructions at another time.
    for (const [before, now] of parts.slice(0, 2)) {
      expect(now?.loose).toEqual(expect.any(String))
      expect(now?.loose).toBe(before?.loose)
    }
    expect(first?.shared).toEqual({ unknown: 'first_request' })
    expect(second?.shared).toMatchObject({ with: parts[2]?.[0]?.fingerprint, messages: 1 })
    expect(JSON.stringify(pi.batches)).not.toContain(SECRET)
    for (const fact of pi.facts()) {
      expect(trajectoryFactSchema.safeParse(fact).error).toBeUndefined()
    }
  })

  it('isn’t told to a Quirky that would refuse the whole event for it', async () => {
    const pi = await requested(async () => OPEN)
    expect(bodies(pi.facts(), 'usage').length).toBeGreaterThan(0)
    expect(JSON.stringify(pi.batches)).not.toContain('"context"')
  })
})

describe('identity', () => {
  it('keeps calls apart that share a provider ID, and leaves names the same on a second reading', async () => {
    const read = async () => {
      const pi = await collecting()
      for (const reply of ['reply-1', 'reply-2']) {
        pi.answer(reply)
        pi.fire('tool_execution_start', call('call-1'))
        pi.fire('tool_execution_end', { ...call('call-1'), isError: false, durationMs: 1 })
      }
      pi.settle()
      await pi.flush()
      return pi.facts().map(({ name }) => name)
    }
    const names = await read()
    expect(names.filter((name) => name.startsWith('tool-end:'))).toHaveLength(2)
    expect(new Set(names).size).toBe(names.length)
    vi.setSystemTime(Date.now() + 60_000)
    expect(await read()).toEqual(names)
  })

  it('links an automatic retry to the request it repeats, and settles once', async () => {
    const pi = await collecting()
    pi.answer('failed-1', 'error')
    pi.startRun()
    pi.answer('reply-1', 'stop')
    pi.settle()
    await pi.flush()
    const requests = bodies(pi.facts(), 'usage')
    expect(requests.map(({ inference, retryOf }) => [inference, retryOf])).toEqual([
      ['user-1', null],
      ['failed-1', 'user-1']
    ])
    expect(bodies(pi.facts(), 'settlement').map(({ outcome }) => outcome)).toEqual(['success'])
  })

  it('ends the call and the child it started, after the module was off and on again', async () => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1'))
    pi.fire('tool_execution_start', call('call-2', 'Agent'))
    const background = { details: { status: 'background', agentId: 'child-1' } }
    pi.fire('tool_execution_end', {
      ...call('call-2', 'Agent'),
      isError: false,
      durationMs: 1,
      result: background
    })
    await pi.flush()
    pi.turnOff()
    await pi.connect()
    pi.fire('tool_execution_end', { ...call('call-1'), isError: false, durationMs: 1 })
    const details = { id: 'child-1', status: 'completed' }
    pi.fire('message_start', {
      message: { role: 'custom', customType: 'subagent-notification', details }
    })
    pi.settle()
    await pi.flush()
    const spansOf = (phase: string) =>
      pi
        .facts()
        .filter(({ body }) => body.phase === phase)
        .map(({ span }) => span)
        .toSorted()
    expect(spansOf('started')).toHaveLength(3)
    expect(spansOf('ended')).toEqual(spansOf('started'))
    const settlement = pi.facts().find(({ body }) => body.type === 'settlement')
    expect(settlement?.missing).toEqual(['capture_started_late'])
  })

  it('shares nothing with the trace under a key that was replaced', async () => {
    let collection = OPEN
    const pi = moduleOver(async () => collection)
    pi.entry('user-1')
    await pi.connect()
    const turn = async (id: string) => {
      pi.startRun()
      pi.answer(id)
      pi.fire('tool_execution_start', { ...call('call-1'), args: { command: 'true' } })
      pi.fire('tool_execution_end', { ...call('call-1'), isError: false, durationMs: 1 })
      pi.settle()
      await pi.flush()
    }
    pi.answerWith(async ({ key, lost }) =>
      key === trajectoryKeyDigest(collection.fingerprintKey)
        ? { open: true, lost }
        : { open: false }
    )
    await turn('reply-1')
    collection = { ...OPEN, fingerprintKey: 'another-project-key-of-32-characters' }
    await turn('reply-2')
    await turn('reply-3')
    const [first, refused, last] = pi.batches
    expect(pi.batches).toHaveLength(3)
    expect(refused?.key).toBe(first?.key)
    expect(last?.key).toBe(trajectoryKeyDigest(collection.fingerprintKey))
    expect(last?.epoch).not.toBe(first?.epoch)
    expect(last?.facts[0]?.sequence).toBe(1)
    const prints = (batch?: Batch) => batch?.facts.flatMap(({ tool }) => tool?.input ?? [])
    expect(prints(first)).toHaveLength(1)
    expect(prints(last)).toHaveLength(1)
    expect(prints(last)).not.toEqual(prints(first))
  })

  it('still sees a call made between a reload and Quirky’s next answer', async () => {
    const before = await collecting()
    before.settle()
    await before.flush()
    const pi = before.reload()
    pi.entry('user-2')
    pi.startRun()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1'))
    pi.fire('tool_execution_end', { ...call('call-1'), isError: false, durationMs: 1 })
    await pi.connect()
    await pi.flush()
    expect(bodies(pi.facts(), 'tool').map(({ phase, name }) => [phase, name])).toEqual([
      ['started', 'bash'],
      ['ended', 'bash']
    ])
  })

  it('leaves a late ending with the run that was cancelled', async () => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1'))
    pi.settle(true)
    pi.startRun()
    pi.fire('tool_execution_end', failed('call-1', SECRET, { durationMs: 1 }))
    await pi.flush()
    const end = pi.facts().find(({ body }) => body.phase === 'ended')
    expect([end?.run, end?.body.outcome]).toEqual([1, 'interruption'])
  })

  it('tells a call that was cut off from one that never began', async () => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.fire('tool_execution_start', call('call-1'))
    pi.fire('tool_execution_start', call('call-2'))
    pi.settle(true)
    pi.fire('tool_execution_end', failed('call-1', 'Command aborted', { durationMs: 1 }))
    pi.fire('tool_execution_end', failed('call-2', 'Operation aborted'))
    await pi.flush()
    const ends = pi.facts().filter(({ body }) => body.phase === 'ended')
    expect(ends.map(({ body }) => body.outcome)).toEqual(['interruption', 'cancellation'])
  })

  it('says that a repeat can’t be ruled out in a turn it saw only in part', async () => {
    const pi = moduleOver(async () => OPEN)
    pi.entry('user-1')
    pi.startRun()
    pi.answer('reply-1')
    await pi.connect()
    pi.fire('tool_execution_start', { ...call('call-1'), args: { command: 'true' } })
    await pi.flush()
    const [start] = bodies(pi.facts(), 'tool')
    expect(start?.retryOf).toEqual({ unknown: 'capture_started_late' })
  })

  it.each([
    ['Pi’s own tool', 'builtin', 1],
    ['a user’s tool of the same name', 'local', 0]
  ])('takes an edit from the result of %s: %s, %i', async (_name, source, count) => {
    const pi = moduleOver(async () => OPEN, undefined, source)
    await pi.connect()
    pi.startRun()
    pi.answer('reply-1')
    pi.fire('tool_execution_end', {
      ...call('call-1', 'edit'),
      isError: false,
      durationMs: 1,
      result: {
        content: [{ type: 'text', text: `Successfully replaced 1 block(s) in ${SECRET}.` }],
        details: { patch: `--- ${SECRET}\n+++ ${SECRET}\n@@ -1,2 +1,2 @@\n same\n--- a\n+++ b` }
      }
    })
    await pi.flush()
    const edits = bodies(pi.facts(), 'edit')
    expect(edits).toHaveLength(count)
    expect(edits).toEqual(
      edits.map(({ file }) => ({
        type: 'edit',
        file,
        change: 'modified',
        addedLines: 1,
        removedLines: 1
      }))
    )
    expect(JSON.stringify(pi.batches)).not.toContain(SECRET)
  })

  it('names a branch after the entry where it left an older one', async () => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.settle()
    pi.moveTo('user-1')
    pi.fire('session_tree', {})
    pi.startRun()
    pi.entry('reply-1b')
    pi.answer('reply-2')
    await pi.flush()
    expect(pi.facts().map(({ body, branch }) => [body.type, branch])).toEqual([
      ['usage', 'main'],
      ['settlement', 'main'],
      ['usage', 'reply-1b']
    ])
  })
})

describe('delivery', () => {
  const addCalls = (pi: Awaited<ReturnType<typeof collecting>>, count: number) => {
    for (let index = 0; index < count; index += 1) {
      pi.fire('tool_execution_start', call(`call-${index}`))
    }
  }

  it('sends the newest revision only, under one sequence number', async () => {
    const pi = await collecting()
    pi.fire('message_start', { message: { role: 'assistant' } })
    for (const output of [1, 2, 3]) {
      pi.fire('message_update', { message: { role: 'assistant', usage: { input: 1, output } } })
    }
    await pi.flush()
    expect(pi.facts().map(({ revision, sequence }) => [revision, sequence])).toEqual([[4, 1]])
  })

  it('calls the cost of a request that never ended partial', async () => {
    const pi = await collecting()
    const usage = { input: 1, output: 1, cost: { total: 0.25, totalFromProvider: true } }
    pi.fire('message_start', { message: { role: 'assistant' } })
    pi.fire('message_update', { message: { role: 'assistant', usage } })
    await pi.flush()
    expect(bodies(pi.facts(), 'usage').at(-1)?.cost).toMatchObject({
      micros: '250000',
      quality: 'partial'
    })
  })

  it('repeats a batch unchanged until it is answered, across a lost connection too', async () => {
    const pi = await collecting()
    const errors = ['busy', 'expired', 'disconnected']
    pi.answerWith(async ({ lost }) => {
      const code = errors.shift()
      if (code) {
        throw new HarnessBridgeError(code)
      }
      return { open: true, lost }
    })
    pi.answer('reply-1')
    addCalls(pi, 3)
    await vi.runAllTimersAsync()
    expect(pi.batches).toHaveLength(3)
    await pi.connect()
    await vi.runAllTimersAsync()
    expect(pi.batches).toHaveLength(4)
    expect(new Set(pi.batches.map(({ facts }) => JSON.stringify(facts))).size).toBe(1)
  })

  it('holds a bounded number of facts while nobody answers, and counts the rest', async () => {
    const pi = await collecting()
    const stuck = Promise.withResolvers<{ open: true; lost: number }>()
    pi.answerWith(() => stuck.promise)
    pi.answer('reply-1')
    await pi.flush()
    addCalls(pi, 600)
    expect(pi.batches).toHaveLength(1)
    pi.answerWith(async ({ lost }) => ({ open: true, lost }))
    stuck.resolve({ open: true, lost: 0 })
    await vi.runAllTimersAsync()
    const numbers = pi.facts().map(({ sequence }) => sequence)
    expect(numbers).toHaveLength(1 + 512)
    expect(numbers.at(-1)).toBe(601)
    expect(pi.batches.at(-1)?.lost).toBe(88)
    expect(pi.shown.at(-1)).toBe('Activity trace: 88 events lost')
  })

  it('shows what it dropped while Quirky is still silent', async () => {
    const pi = await collecting()
    pi.answerWith(() => new Promise(() => {}))
    pi.answer('reply-1')
    await pi.flush()
    addCalls(pi, 600)
    pi.settle()
    expect(pi.shown.at(-1)).toBe('Activity trace: 89 events lost')
  })

  it('drops a batch Quirky will never take, instead of holding up the next', async () => {
    const pi = await collecting()
    let refusals = 1
    pi.answerWith(async ({ lost }) => {
      if (refusals > 0) {
        refusals -= 1
        throw new HarnessBridgeError('invalid')
      }
      return { open: true, lost }
    })
    pi.answer('reply-1')
    await pi.flush()
    pi.answer('reply-2')
    await pi.flush()
    expect(pi.batches.map(({ lost, facts }) => [lost, facts.length])).toEqual([
      [0, 1],
      [1, 1]
    ])
  })

  it('drops everything when a person turns the module off', async () => {
    const pi = await collecting()
    pi.answer('reply-1')
    pi.turnOff()
    pi.answer('reply-2')
    await vi.runAllTimersAsync()
    expect(pi.batches).toEqual([])
  })
})

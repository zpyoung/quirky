// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  ChatContextChange,
  ChatContextEntry,
  ChatContextInspection
} from '../../../../../shared/chat-context/chat-context'
import type {
  TraceCacheChange,
  TraceCostAnswer,
  TraceCostReport,
  TraceRequest
} from '../../../../../shared/trace-cost'
import {
  AGENT_SESSION_CONTEXT_RUNTIME_CAPABILITY,
  AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/protocol-version'
import type { KnowledgeEntryView } from '../../../../../shared/project-knowledge/project-knowledge'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  loadHostStructuredAgents,
  resetHostStructuredAgentsForTests
} from '@/runtime/host-structured-agents'
import { ChatContextAction } from './ChatContextAction'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  draft: false,
  support: 'supported',
  knowledge: 'unknown',
  store: {
    runtimeStatusByEnvironmentId: new Map([['env-1', { status: { runtimeId: 'rt-1' } }]])
  }
}))
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (select: (state: typeof mocks.store) => unknown) => select(mocks.store),
    { getState: () => mocks.store, subscribe: () => () => {} }
  )
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.call }))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (_target: unknown, capability: string) =>
    capability === AGENT_SESSION_CONTEXT_RUNTIME_CAPABILITY
      ? mocks.support
      : capability === AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY
        ? mocks.knowledge
        : 'unknown'
}))

vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  useStructuredAgentSessionLaunchDraft: () => mocks.draft
}))

const AGENT = 'bolt-p0123456789'
const PAIRED: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }

const entry = (id: string, more: Partial<ChatContextEntry> = {}): ChatContextEntry => ({
  id,
  section: 'working',
  scope: 'chat',
  author: 'user',
  text: `text of ${id}`,
  revision: '1',
  required: false,
  estimatedTokens: 1_200,
  included: true,
  reason: 'fits',
  sent: null,
  ...more
})
const inspection = (more: Partial<ChatContextInspection> = {}): ChatContextInspection => ({
  standing: { state: 'on' },
  goal: null,
  entries: [],
  budget: {
    windowTokens: null,
    limitTokens: 4_000,
    implementationTokens: null,
    verificationTokens: null,
    conversationTokens: null,
    requiredTokens: 0,
    usedTokens: 0,
    overflow: 'none'
  },
  nextDigest: null,
  lastRequest: null,
  ...more
})

/** A host with one chat; `changes` is what people asked of it. */
function host(context: ChatContextInspection, driver = 'pi-rpc') {
  const changes: ChatContextChange[] = []
  const answer = {
    changed: { ok: true, context } as object,
    cost: async (): Promise<TraceCostAnswer> => ({ status: 'not-observed', reason: 'not_enabled' })
  }
  mocks.call.mockImplementation(
    async (_target: unknown, method: string, params: { change: ChatContextChange }) => {
      if (method === 'agentSession.context') {
        return context
      }
      if (method === 'agentSession.contextChange') {
        changes.push(params.change)
        return answer.changed
      }
      if (method === 'traceObservation.cost') {
        return answer.cost()
      }
      return { agents: [{ agent: AGENT, capabilities: {}, driver }] }
    }
  )
  return { changes, answer }
}

async function show(): Promise<void> {
  await act(() =>
    loadHostStructuredAgents(
      'runtime:env-1',
      [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
      'rt-1'
    )
  )
  render(<ChatContextAction target={PAIRED} sessionId="chat-1" agent={AGENT} turn="ready" />)
}

async function open(): Promise<HTMLElement> {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Context' }))
  return screen.findByRole('dialog', { name: 'Pinned context' })
}

beforeEach(() => {
  mocks.call.mockReset()
  mocks.support = 'supported'
  mocks.draft = false
  mocks.knowledge = 'unknown'
})
afterEach(() => {
  cleanup()
  resetHostStructuredAgentsForTests()
  localStorage.clear()
})

it('is only there for an agent on Pi’s own protocol', async () => {
  host(inspection(), 'acp')
  await show()
  expect(screen.queryByRole('button', { name: 'Context' })).toBeNull()
})

it('gives the focus back to its button when it closes', async () => {
  host(inspection())
  const sheet = await open()
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Context' })).toHaveFocus())
})

it('waits for the first message, which is what creates the chat', async () => {
  mocks.draft = true
  host(inspection())
  await show()
  expect(screen.queryByRole('button', { name: 'Context' })).toBeNull()
})

it('asks for an update where the chat’s computer runs an older Quirky, and asks it nothing', async () => {
  mocks.support = 'unsupported'
  host(inspection())
  const sheet = await open()
  expect(sheet).toHaveTextContent('Update Quirky on this chat’s computer to pin context.')
  expect(mocks.call).not.toHaveBeenCalledWith(
    expect.anything(),
    'agentSession.context',
    expect.anything(),
    expect.anything()
  )
})

it('says that nothing is sent on a build nobody tested', async () => {
  host(
    inspection({
      standing: { state: 'off', reason: 'not-tested', build: 'Pi-Bolt 1.99.0 on linux-x64' },
      entries: [entry('pin-1')]
    })
  )
  const sheet = await open()
  await waitFor(() =>
    expect(sheet).toHaveTextContent('Quirky hasn’t tested it with Pi-Bolt 1.99.0 on linux-x64')
  )
  expect(sheet).toHaveTextContent('Nothing is sent')
  expect(sheet).toHaveTextContent('text of pin-1Not sent')
  expect(sheet).not.toHaveTextContent('Included')
})

it('tells the plan from what was sent, and explains what was left out', async () => {
  host(
    inspection({
      entries: [
        entry('kept', { required: true, reason: 'required', sent: 1 }),
        entry('waiting', { included: false, reason: 'over-budget', sent: 0 })
      ],
      budget: {
        ...inspection().budget,
        windowTokens: 32_000,
        limitTokens: 3_200,
        implementationTokens: 12_800,
        verificationTokens: 3_200,
        requiredTokens: 4_059,
        usedTokens: 4_059,
        overflow: 'required'
      },
      nextDigest: 'a'.repeat(64),
      lastRequest: {
        at: 1,
        digest: 'b'.repeat(64),
        copies: 1,
        stale: false,
        windowTokens: 32_000,
        conversationTokens: 10,
        entries: [],
        parts: { system: 1, tools: 1, conversation: 1, pinned: 4_000 },
        tools: 7,
        projectFiles: [{ name: 'AGENTS.md', tokens: 8, sent: true }]
      }
    })
  )
  const sheet = await open()
  await waitFor(() => expect(sheet).toHaveTextContent('text of kept'))
  expect(sheet).toHaveTextContent('about 4,059 of 3,200 tokens. They’re all sent anyway')
  expect(sheet).toHaveTextContent('Your pins have changed since this request.')
  expect(sheet).toHaveTextContent('Token counts are estimates.')
  expect(sheet).toHaveTextContent('AGENTS.md')
  const [kept, waiting] = within(sheet)
    .getAllByRole('listitem')
    .filter((row) => row.dataset.chatContextEntry)
  expect(kept).toHaveTextContent('Was in the last request')
  expect(waiting).toHaveTextContent('Left outNo room')
})

it('pins, agrees to a suggestion, and unpins the revision on screen', async () => {
  const { changes } = host(
    inspection({
      entries: [
        entry('mine', { revision: '3' }),
        entry('idea', { author: 'agent', included: false, reason: 'suggested', required: true })
      ]
    })
  )
  const sheet = await open()
  const field = await within(sheet).findByLabelText('New pin')
  fireEvent.change(field, { target: { value: ' keep the API ' } })
  fireEvent.change(within(sheet).getByLabelText('Source link (optional)'), {
    target: { value: 'https://example.com/spec' }
  })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Pin' }))
  await waitFor(() => expect(field).toHaveValue(''))
  const rows = within(sheet)
    .getAllByRole('listitem')
    .filter((row) => row.dataset.chatContextEntry)
  fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Unpin' }))
  await waitFor(() => expect(changes).toHaveLength(2))
  fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Pin it' }))
  await waitFor(() => expect(changes).toHaveLength(3))
  expect(changes).toEqual([
    {
      kind: 'pin',
      id: expect.any(String),
      text: 'keep the API',
      section: 'working',
      scope: 'chat',
      required: false,
      source: { label: 'https://example.com/spec', url: 'https://example.com/spec' }
    },
    { kind: 'unpin', id: 'mine', revision: '3' },
    { kind: 'revise', id: 'idea', revision: '1', text: 'text of idea', required: true }
  ])
})

it('reads both parts of the next request again once either of them changed', async () => {
  mocks.knowledge = 'supported'
  const lesson: KnowledgeEntryView = {
    id: 'kn_lesson-1',
    revision: 1,
    kind: 'guidance',
    text: 'Retries need a limit.',
    scope: { paths: [], symbols: [] },
    confidence: 'high',
    status: 'provisional',
    basis: null,
    origin: { by: 'agent', at: 1, sessionId: 'chat-1', sameWorkspace: true },
    conditions: [],
    holds: [],
    use: 'waiting',
    matched: [],
    sent: null
  }
  // Both answers come from the same host, which plans one request from pins and entries.
  const planned = { tokens: 0, entry: lesson }
  const context = () =>
    inspection({ budget: { ...inspection().budget, usedTokens: planned.tokens } })
  const knowledge = () => ({
    project: { kind: 'project', name: 'Importer' },
    standing: { state: 'on' },
    pinnedContext: { state: 'on' },
    entries: [planned.entry]
  })
  host(inspection())
  const others = mocks.call.getMockImplementation()
  mocks.call.mockImplementation(async (target: unknown, method: string, params: unknown) => {
    switch (method) {
      case 'agentSession.context':
        return context()
      case 'agentSession.knowledge':
        return knowledge()
      case 'agentSession.knowledgeChange':
        planned.tokens = 321
        planned.entry = { ...lesson, revision: 2, status: 'active', use: 'sent-next' }
        return { ok: true, knowledge: knowledge() }
      case 'agentSession.contextChange':
        planned.tokens = 3_999
        planned.entry = { ...planned.entry, use: 'over-budget' }
        return { ok: true, context: context() }
      default:
        return others?.(target, method, params)
    }
  })
  const sheet = await open()
  await waitFor(() => expect(sheet).toHaveTextContent('about 0 of 4,000 tokens'))
  fireEvent.click(await within(sheet).findByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(sheet).toHaveTextContent('about 321 of 4,000 tokens'))
  expect(sheet).toHaveTextContent('In the next request')
  fireEvent.change(within(sheet).getByLabelText('New pin'), { target: { value: 'a long pin' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Pin' }))
  await waitFor(() => expect(sheet).toHaveTextContent('about 3,999 of 4,000 tokens'))
  await waitFor(() => expect(sheet).not.toHaveTextContent('In the next request'))
})

it('offers no change to a goal that was replaced', async () => {
  host(
    inspection({
      entries: [
        entry('old', {
          section: 'history',
          scope: 'objective',
          included: false,
          reason: 'superseded'
        })
      ]
    })
  )
  const sheet = await open()
  const old = (await within(sheet).findByText('text of old')).closest('li')!
  expect(old).toHaveTextContent('The goal changed')
  expect(within(old).queryAllByRole('button')).toEqual([])
})

it('says which parts of a request it couldn’t tell apart, and that a resource is too large', async () => {
  host(
    inspection({
      entries: [
        entry('huge', {
          author: 'resource',
          scope: 'resource',
          policy: 'required',
          required: true,
          included: false,
          reason: 'too-large'
        })
      ],
      budget: { ...inspection().budget, overflow: 'too-large' },
      lastRequest: {
        at: 1,
        digest: null,
        copies: 0,
        stale: false,
        windowTokens: null,
        conversationTokens: null,
        entries: [],
        parts: { system: null, tools: null, conversation: 12, pinned: 0 },
        tools: null,
        projectFiles: []
      }
    })
  )
  const sheet = await open()
  await waitFor(() =>
    expect(sheet).toHaveTextContent('Instructions to the agentNot found in the request')
  )
  expect(sheet).toHaveTextContent('ToolsNot found in the request')
  expect(sheet).toHaveTextContent('Conversationabout 12 tokens')
  expect(sheet).toHaveTextContent('Too large to send, even though it’s required')
  expect(sheet).toHaveTextContent('Your required pins are still sent.')
})

it('keeps the typed words when the host refuses them, and says why', async () => {
  const { answer } = host(inspection())
  answer.changed = { ok: false, reason: 'looks-like-credential' }
  const sheet = await open()
  const field = await within(sheet).findByLabelText('New pin')
  fireEvent.change(field, { target: { value: 'the key' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Pin' }))
  expect(await within(sheet).findByRole('alert')).toHaveTextContent(
    'This looks like a password or key, so it wasn’t saved.'
  )
  expect(field).toHaveValue('the key')
})

const lost = (
  id: string,
  explanation: TraceCacheChange | { unknown: string },
  more: Partial<TraceRequest> = {}
): TraceRequest => {
  const unknown = { unknown: 'not_reported' }
  return {
    id,
    at: '2026-12-25T00:00:00.000Z',
    turn: 2,
    actor: { kind: 'main' },
    purpose: 'answer',
    retry: false,
    model: unknown,
    isFinished: true,
    tokens: {
      input: unknown,
      output: unknown,
      cacheRead: unknown,
      cacheWrite: unknown,
      reasoning: unknown
    },
    price: unknown,
    inputGrowth: 4_900,
    after: [
      { kind: 'tool', name: 'read', count: 2 },
      { kind: 'tool', name: null, count: 1 }
    ],
    cache: {
      state: 'lost',
      held: 900,
      lost: 900,
      explanation,
      alsoChanged: [],
      sameMessages: null,
      elapsedMs: 1_000
    },
    sameStartTokens: null,
    ...more
  }
}

function costReport(): TraceCostReport {
  const none = { tokens: null, unknownRequests: 3 }
  const never = { reads: 0, tokens: 0, unknownSize: 0 }
  return {
    collection: 'collection-1',
    total: {
      requests: 3,
      tokens: {
        input: { tokens: 2_000, unknownRequests: 1 },
        output: none,
        cacheRead: { tokens: 500, unknownRequests: 1 },
        cacheWrite: none,
        reasoning: none
      },
      prices: [
        { currency: 'USD', micros: 777, requests: 1, basis: { kind: 'charge' } },
        {
          currency: 'USD',
          micros: 4_360,
          requests: 1,
          basis: {
            kind: 'estimate',
            table: { name: 'quirky-claude-list', version: 'f96dedc47af9' }
          }
        }
      ],
      unpriced: { requests: 1, tokens: null },
      cacheReadRatio: 0.25
    },
    byModel: [],
    byActor: [],
    byTurn: [],
    requests: [],
    largestIncreases: [lost('grown', 'model', { actor: { kind: 'child', number: 1 } })],
    recentLosses: [
      lost('timed', 'system_time'),
      lost('missed', { unknown: 'same_start' }),
      lost('silent', { unknown: 'context_not_recorded' })
    ],
    cache: { compared: 3, losses: 3, lostTokens: 2_700, unknown: 0, explanations: [] },
    repeatedReads: {
      rule: 1,
      compared: 0,
      notRecorded: 0,
      avoidable: never,
      revised: never,
      afterCompaction: never,
      afterEviction: never,
      leftOut: never,
      recalled: never
    },
    childrenNotReported: 0,
    childTotalsLeftOut: 0,
    turnsPartlyCollected: 1,
    replays: 0,
    coverage: { refused: 0, removed: 0, missing: 0 }
  }
}

const costShown = async (sheet: HTMLElement, status: string): Promise<HTMLElement> => {
  const find = () => sheet.querySelector<HTMLElement>(`[data-chat-context-cost="${status}"]`)
  await waitFor(() => expect(find()).not.toBeNull())
  return find()!
}

it('tells charges, estimates and unknowns apart, and calls no change the cause of a loss', async () => {
  const { answer } = host(inspection())
  answer.cost = async () => ({ status: 'report', report: costReport() })
  const cost = await costShown(await open(), 'report')
  expect(cost).toHaveAccessibleName('Cost and prompt reuse')
  expect(cost).toHaveTextContent('Charged by the provider0.0008 USD')
  expect(cost).toHaveTextContent('Estimate from quirky-claude-list f96dedc47af90.0044 USD')
  expect(cost).toHaveTextContent('Requests without a price1, tokens unknown')
  expect(cost).toHaveTextContent('OutputUnknown')
  expect(cost).toHaveTextContent('500 tokens, 25% of input')
  expect(cost).toHaveTextContent('These sums can be too low.')
  expect(cost).toHaveTextContent('Requests that didn’t report all their tokens: 3')
  expect(cost).toHaveTextContent('Turns that Observe collected only in part: 1')
  expect(cost).toHaveTextContent('doesn’t prove it was the cause')
  expect(
    within(cost)
      .getAllByRole('listitem')
      .map((row) => row.textContent)
  ).toEqual([
    '+4,900 tokensTurn 2 · Child agent 1 · after read ×2, another tool ×1',
    'Only a date or time in the instructions changed900 tokensTurn 2 · after read ×2, another tool ×1',
    'Unknown: nothing Quirky recorded had changed900 tokensTurn 2 · after read ×2, another tool ×1',
    'Unknown: Quirky didn’t record what changed900 tokensTurn 2 · after read ×2, another tool ×1'
  ])
})

it('says that a chat isn’t observed instead of that it cost nothing', async () => {
  host(inspection())
  const cost = await costShown(await open(), 'not-observed')
  expect(cost).toHaveTextContent('so its costs aren’t known')
  expect(cost).toHaveTextContent('quirky observe enable')
})

it('asks for an update once where the host can’t tell a cost, and retries a failed read', async () => {
  const { answer } = host(inspection())
  answer.cost = async () => {
    throw new Error('method_not_found')
  }
  const sheet = await open()
  expect(await costShown(sheet, 'older-host')).toHaveTextContent(
    'Update Quirky on this chat’s computer to see costs.'
  )
  expect(within(sheet).getAllByText(/Update Quirky/)).toHaveLength(1)

  cleanup()
  answer.cost = async () => {
    throw new Error('the connection closed')
  }
  const failed = await costShown(await open(), 'failed')
  answer.cost = async () => ({ status: 'report', report: costReport() })
  fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }))
  await costShown(failed.parentElement!, 'report')
})

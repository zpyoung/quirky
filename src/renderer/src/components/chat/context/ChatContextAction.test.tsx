// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  ChatContextChange,
  ChatContextEntry,
  ChatContextInspection
} from '../../../../../shared/chat-context/chat-context'
import { AGENT_SESSION_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/protocol-version'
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
    capability === AGENT_SESSION_CONTEXT_RUNTIME_CAPABILITY ? mocks.support : 'unknown'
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
  const answer = { changed: { ok: true, context } as object }
  mocks.call.mockImplementation(
    async (_target: unknown, method: string, params: { change: ChatContextChange }) => {
      if (method === 'agentSession.context') {
        return context
      }
      if (method === 'agentSession.contextChange') {
        changes.push(params.change)
        return answer.changed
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

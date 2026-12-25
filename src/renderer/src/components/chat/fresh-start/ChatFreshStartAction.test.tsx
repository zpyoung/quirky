// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FreshStartPreview } from '../../../../../shared/fresh-start'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/protocol-version'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  loadHostStructuredAgents,
  resetHostStructuredAgentsForTests
} from '@/runtime/host-structured-agents'
import { ChatFreshStartAction } from './ChatFreshStartAction'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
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
  useStructuredAgentSessionHostCapabilityState: () => mocks.support
}))
vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  useStructuredAgentSessionLaunchDraft: () => false
}))

const AGENT = 'bolt-p0123456789'
const PAIRED: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
const PREVIEW: FreshStartPreview = {
  ok: true,
  previewId: 'preview-1',
  isWorking: true,
  kept: [
    { id: 'm', kind: 'request', text: 'Fix the timeout.', standing: 'approved' },
    { id: 'c', kind: 'claim', text: 'Unit tests', standing: 'unverified' }
  ],
  left: [{ kind: 'agent-messages', count: 4 }],
  corrections: { remaining: 1 }
}

type StartParams = { previewId: string; note?: string }

async function show(
  answers: { preview?: FreshStartPreview; start?: unknown[]; driver?: string } = {}
) {
  const { preview = PREVIEW, start = [], driver = 'pi-rpc' } = answers
  const starts: StartParams[] = []
  mocks.call.mockImplementation(async (_target: unknown, method: string, params: StartParams) => {
    if (method === 'agentSession.freshStartPreview') {
      return preview
    }
    if (method === 'agentSession.freshStart') {
      starts.push(params)
      const answer = start.shift()
      if (answer instanceof Error) {
        throw answer
      }
      return answer
    }
    return { agents: [{ agent: AGENT, capabilities: {}, driver }] }
  })
  await act(() =>
    loadHostStructuredAgents(
      'runtime:env-1',
      [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
      'rt-1'
    )
  )
  const onStarted = vi.fn()
  render(
    <ChatFreshStartAction target={PAIRED} sessionId="chat-1" agent={AGENT} onStarted={onStarted} />
  )
  return { starts, onStarted }
}

const button = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  mocks.call.mockReset()
  mocks.support = 'supported'
})
afterEach(() => {
  cleanup()
  resetHostStructuredAgentsForTests()
})

it.each([
  ['an older host', 'unsupported', 'pi-rpc'],
  ['an agent on another protocol', 'supported', 'acp']
])('has no button for %s', async (_what, support, driver) => {
  mocks.support = support
  await show({ driver })
  expect(screen.queryByRole('button', { name: 'Start fresh' })).toBeNull()
})

it('shows what is kept and left, and changes nothing when it is closed', async () => {
  const { starts } = await show()
  fireEvent.click(button('Start fresh'))
  const dialog = await screen.findByRole('dialog', { name: 'Start this request fresh?' })
  expect(dialog).toHaveTextContent('Your requestFix the timeout.')
  expect(dialog).toHaveTextContent('The agent said this passedNot verifiedUnit tests')
  expect(dialog).toHaveTextContent('Agent messages: 4')
  expect(dialog).toHaveTextContent('Starting fresh stops all of it.')
  expect(dialog).toHaveTextContent('Automatic corrections left for this request: 1.')
  fireEvent.click(button('Cancel'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(button('Start fresh')).toHaveFocus())
  expect(starts).toEqual([])
})

it('says which of the limits of this chat the new one is free of', async () => {
  await show({ preview: { ...PREVIEW, endingLimits: ['time'] } })
  fireEvent.click(button('Start fresh'))
  const dialog = await screen.findByRole('dialog', { name: 'Start this request fresh?' })
  expect(dialog).toHaveTextContent('This chat’s time limit ends with it. The new chat has none.')
  expect(dialog).not.toHaveTextContent('cost limit')
})

it('lets the person read a long message whole before they agree', async () => {
  const text = `Fix the timeout.\n${'log line\n'.repeat(60)}Keep the public names.`
  await show({
    preview: {
      ...PREVIEW,
      kept: [{ id: 'm', kind: 'request', text, standing: 'approved' }, ...PREVIEW.kept.slice(1)],
      left: [{ kind: 'cut-characters', count: 7 }]
    }
  })
  fireEvent.click(button('Start fresh'))
  const dialog = await screen.findByRole('dialog', { name: 'Start this request fresh?' })
  expect(dialog).toHaveTextContent('Characters cut from your long messages: 7')
  const words = screen.getByText(/Keep the public names\./)
  expect(words).toHaveClass('line-clamp-3')
  // Only the long item has something more to show.
  fireEvent.click(button('Show more'))
  expect(words).not.toHaveClass('line-clamp-3')
  fireEvent.click(button('Show less'))
  expect(words).toHaveClass('line-clamp-3')
})

it('asks about a lost answer with the same press, then opens the new chat', async () => {
  const { starts, onStarted } = await show({
    start: [new Error('lost'), { ok: true, sessionId: 'chat-2', agent: AGENT }]
  })
  fireEvent.click(button('Start fresh'))
  await screen.findByRole('dialog', { name: 'Start this request fresh?' })
  fireEvent.change(screen.getByLabelText('Note for the new agent (optional)'), {
    target: { value: 'Leave the retries.' }
  })
  fireEvent.click(screen.getAllByRole('button', { name: 'Start fresh' }).at(-1)!)
  await screen.findByRole('dialog', { name: 'No new chat yet' })
  expect(onStarted).not.toHaveBeenCalled()

  fireEvent.click(button('Check again'))
  await waitFor(() => expect(onStarted).toHaveBeenCalledExactlyOnceWith('chat-2', AGENT))
  expect(starts).toHaveLength(2)
  expect(starts[0]).toMatchObject({ previewId: 'preview-1', note: 'Leave the retries.' })
  expect(starts[1]).toEqual(starts[0])
})

it('offers the chat a request already went on in, and no second one', async () => {
  const { onStarted } = await show({
    preview: { ...PREVIEW, startedAs: 'chat-2' },
    start: [{ ok: true, sessionId: 'chat-2', agent: AGENT, existing: true }]
  })
  fireEvent.click(button('Start fresh'))
  await screen.findByRole('dialog', { name: 'Already started fresh' })
  fireEvent.click(button('Open that chat'))
  await waitFor(() => expect(onStarted).toHaveBeenCalledExactlyOnceWith('chat-2', AGENT))
})

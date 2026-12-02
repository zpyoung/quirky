import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY } from '../../../../src/shared/agent-session-brainstorm/brainstorm-capability'
import type { Thread } from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { validateBrainstormStep } from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'
import type { RpcClient } from '../../transport/rpc-client'
import { callAgentSession } from '../mobile-structured-agent-session-rpc'
import { MobileBrainstormStepCard } from './MobileBrainstormStepCard'
import type { MobileBrainstormStepEntry } from './mobile-brainstorm-model'
import { createMobileBrainstormActions } from './mobile-brainstorm-operations'

vi.mock('react-native', () => ({
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))

vi.mock('lucide-react-native', () => ({ Check: 'Check', X: 'X' }))

vi.mock('../../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))

vi.mock('../../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('../MobileNativeChatVisualFrame', () => ({ MobileNativeChatVisualFrame: 'VisualFrame' }))
vi.mock('../mobile-structured-agent-session-rpc', () => ({ callAgentSession: vi.fn() }))

const callHost = vi.mocked(callAgentSession)

function stepEntry(raw: unknown, threads: readonly Thread[] = []): MobileBrainstormStepEntry {
  const checked = validateBrainstormStep(raw)
  if (!checked.ok) {
    throw new Error(checked.error)
  }
  return {
    itemId: 'item-1',
    stepId: '0001',
    brainstormId: '00000000-0000-4000-8000-000000000001',
    state: 'open',
    step: checked.step,
    answer: null,
    threads
  }
}

describe('MobileBrainstormStepCard', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    callHost.mockReset()
    callHost.mockImplementation(async (_client, method) => {
      if (method === 'agentSession.history') {
        return { ok: true, page: { fence: 7 } }
      }
      return method === 'agentSession.brainstorm.readDraft' ? { draft: null } : { ok: true }
    })
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('submits a questions answer through agentSession.brainstorm.submit', async () => {
    const client: RpcClient = Object.create(null)
    const actions = createMobileBrainstormActions({ client, sessionId: 'chat-1' })
    const entry = stepEntry({
      v: 1,
      kind: 'questions',
      stage: 'questions',
      title: 'Scope',
      questions: [
        {
          id: 'scope',
          type: 'single',
          prompt: 'Which scope?',
          options: [
            { id: 'small', label: 'Small' },
            { id: 'large', label: 'Large' }
          ]
        }
      ]
    })

    await act(async () => {
      renderer = create(
        createElement(MobileBrainstormStepCard, { entry, actions, capabilities: [] })
      )
    })
    const options = renderer!.root.findAllByProps({ accessibilityRole: 'radio' })
    await act(async () => options[1]!.props.onPress())
    await act(async () =>
      renderer!.root.findByProps({ accessibilityLabel: 'Submit' }).props.onPress()
    )

    expect(callHost).toHaveBeenCalledWith(
      client,
      'agentSession.brainstorm.submit',
      expect.objectContaining({
        stepId: '0001',
        answer: { kind: 'questions', answers: { scope: { selected: ['large'] } } },
        envelope: expect.objectContaining({ sessionId: 'chat-1', expectedRuntimeFence: 7 })
      })
    )
  })

  it('opens a mock review on the desktop for a phone without the mock frame capability', async () => {
    const entry = stepEntry({
      v: 1,
      kind: 'mock-review',
      stage: 'ux-review',
      title: 'UX review',
      version: 2
    })
    const render = async (capabilities: readonly string[]) => {
      await act(async () => {
        renderer = create(
          createElement(MobileBrainstormStepCard, { entry, actions: null, capabilities })
        )
      })
      return JSON.stringify(renderer!.toJSON())
    }

    expect(await render([])).toContain('Open on desktop')
    act(() => renderer?.unmount())
    const capable = await render([BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY])
    expect(capable).toContain('Review the mock')
    expect(capable).not.toContain('Open on desktop')
  })

  it("shows a spec section's thread and replies in it through agentSession.brainstorm.comment", async () => {
    const client: RpcClient = Object.create(null)
    const actions = createMobileBrainstormActions({ client, sessionId: 'chat-1' })
    const entry = stepEntry(
      {
        v: 1,
        kind: 'spec-review',
        stage: 'spec',
        title: 'Spec',
        format: 'markdown',
        sections: [{ id: 'goals', title: 'Goals', body_md: 'Ship it.' }]
      },
      [
        {
          id: 'thread-1',
          blockId: 'spec:goals',
          messages: [
            { from: 'owner', text: 'Too vague', at: '2026-11-30T10:00:00Z' },
            { from: 'agent', text: 'Tightened it', at: '2026-11-30T10:05:00Z' }
          ],
          resolution: 'addressed'
        },
        {
          id: 'thread-2',
          blockId: 'spec:other',
          messages: [{ from: 'owner', text: 'Elsewhere', at: '2026-11-30T10:00:00Z' }]
        }
      ]
    )

    await act(async () => {
      renderer = create(
        createElement(MobileBrainstormStepCard, { entry, actions, capabilities: [] })
      )
    })
    const shown = JSON.stringify(renderer!.toJSON())
    expect(shown).toContain('Tightened it')
    expect(shown).toContain('Addressed')
    expect(shown).not.toContain('Elsewhere')

    await act(async () =>
      renderer!.root.findByProps({ accessibilityLabel: 'Comment' }).props.onPress()
    )
    await act(async () =>
      renderer!.root
        .findByProps({ placeholder: 'Comment on this section' })
        .props.onChangeText('Still unclear')
    )
    await act(async () =>
      renderer!.root.findByProps({ accessibilityLabel: 'Send comment' }).props.onPress()
    )

    expect(callHost).toHaveBeenCalledWith(
      client,
      'agentSession.brainstorm.comment',
      expect.objectContaining({
        blockId: 'spec:goals',
        threadId: 'thread-1',
        text: 'Still unclear'
      })
    )
  })

  it('starts a design section thread on the step-scoped block id', async () => {
    const client: RpcClient = Object.create(null)
    const actions = createMobileBrainstormActions({ client, sessionId: 'chat-1' })
    const entry = stepEntry({
      v: 1,
      kind: 'design-section',
      stage: 'design',
      title: 'Design',
      index: 1,
      total: 2,
      sections: [{ id: 'data', title: 'Data', body_md: 'Tables.' }]
    })

    await act(async () => {
      renderer = create(
        createElement(MobileBrainstormStepCard, { entry, actions, capabilities: [] })
      )
    })
    await act(async () =>
      renderer!.root.findByProps({ accessibilityLabel: 'Comment' }).props.onPress()
    )
    await act(async () =>
      renderer!.root
        .findByProps({ placeholder: 'Comment on this section' })
        .props.onChangeText('Add an index')
    )
    await act(async () =>
      renderer!.root.findByProps({ accessibilityLabel: 'Send comment' }).props.onPress()
    )

    const call = callHost.mock.calls.find(
      ([, method]) => method === 'agentSession.brainstorm.comment'
    )
    expect(call?.[2]).toEqual(
      expect.objectContaining({ blockId: 'step:0001:data', text: 'Add an index' })
    )
    expect(call?.[2]).not.toHaveProperty('threadId')
  })
})

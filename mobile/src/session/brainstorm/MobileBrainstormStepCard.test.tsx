import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY } from '../../../../src/shared/agent-session-brainstorm/brainstorm-capability'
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

function stepEntry(raw: unknown): MobileBrainstormStepEntry {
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
    answer: null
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
})

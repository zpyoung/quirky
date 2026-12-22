import { createElement, type ComponentProps } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import type { AgentChildWorkView } from '../../../src/shared/agent-status-child-work-view'
import type { AgentSessionBackgroundTaskState } from '../../../src/shared/agent-session-wire'
import { agentChildRowContextForSessionStream } from '../../../src/shared/agent-child-row-stream-context'
import { structuredSessionBackgroundTasksView } from '../../../src/shared/structured-session-background-tasks-view'
import { useMobileNativeChatComposerTray } from './use-mobile-native-chat-composer-tray'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Dimensions: { get: () => ({ width: 430, height: 900 }) },
    useWindowDimensions: () => ({ fontScale: 1 })
  })
)

vi.mock('../components/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('../components/AgentStateDot', () => ({
  AGENT_WORKING_COLOR: '#6fb3ff',
  AgentStateDot: 'AgentStateDot'
}))
vi.mock('../hooks/use-now', () => ({ useNow: () => 100_000 }))

const CARD = {
  messageId: 'waiting-1',
  text: 'next',
  state: 'waiting' as const,
  paused: false,
  needsAttention: false,
  caption: null,
  attribution: null
}

const CHILD: AgentChildWorkView = {
  id: 'a',
  providerId: 'task-a',
  kind: 'agent',
  description: 'review a',
  state: 'working',
  membership: 'live',
  firstObservedAt: 90_000,
  observedAt: 99_000,
  stoppable: true,
  invocation: { invocationId: 'spawn-a', generation: 1 }
}
const RUNNING: AgentSessionBackgroundTaskState = { state: 'monitoring', children: [CHILD] }

function tasks(
  sessionKey: string,
  state: AgentSessionBackgroundTaskState | null
): MobileStructuredBackgroundTasks {
  return {
    sessionKey,
    view: structuredSessionBackgroundTasksView(state, null),
    rowContext: agentChildRowContextForSessionStream(true, 0),
    stop: vi.fn(async () => ({ status: 'rejected' as const }))
  }
}

const NEVER_RESUMES = (): Promise<boolean> => new Promise<boolean>(() => undefined)

function Slot({
  sessionKey,
  onResume = NEVER_RESUMES,
  backgroundTasks = null
}: {
  sessionKey: string
  onResume?: () => Promise<boolean>
  backgroundTasks?: MobileStructuredBackgroundTasks | null
}): React.JSX.Element {
  const tray = useMobileNativeChatComposerTray({
    queued: { cards: [CARD], pause: { reason: 'stopped' }, onResume, sessionKey },
    backgroundTasks
  })
  return createElement('View', null, tray.content)
}

describe('useMobileNativeChatComposerTray', () => {
  function mountSlot() {
    const renderer = mountTree(createElement('View'))
    return {
      renderer,
      show: (props: ComponentProps<typeof Slot>) =>
        act(async () => renderer.update(createElement(Slot, props)))
    }
  }

  it("never lets one conversation's pending Resume disable another's", async () => {
    const pending = vi.fn(() => new Promise<boolean>(() => undefined))
    const { renderer, show } = mountSlot()
    const resume = () =>
      renderer.root.findByProps({ accessibilityLabel: 'Resume sending the queued messages' })
    await show({ sessionKey: 'session-a', onResume: pending })
    await act(async () => resume().props.onPress())
    expect(resume().props.disabled).toBe(true)
    await show({ sessionKey: 'session-b', onResume: pending })
    expect(resume().props.disabled).toBe(false)
  })

  function stripRows(renderer: ReactTestRenderer) {
    return renderer.root.findAll((node) => node.props.testID === 'background-task-row')
  }

  function openStrip(renderer: ReactTestRenderer): void {
    const header = renderer.root
      .findByProps({ testID: 'background-tasks-strip' })
      .find(
        (node) =>
          String(node.type) === 'Pressable' && node.props.accessibilityState?.expanded !== undefined
      )
    act(() => header.props.onPress())
  }

  const conversation = (key: string, state: AgentSessionBackgroundTaskState | null) => ({
    sessionKey: key,
    backgroundTasks: tasks(key, state)
  })

  it('keeps the strip open across a moment with nothing running', async () => {
    const { renderer, show } = mountSlot()
    await show(conversation('s-a', RUNNING))
    openStrip(renderer)
    expect(stripRows(renderer)).toHaveLength(1)
    await show(conversation('s-a', null))
    expect(stripRows(renderer)).toHaveLength(0)
    await show(conversation('s-a', RUNNING))
    expect(stripRows(renderer)).toHaveLength(1)
  })

  it("starts another conversation's strip closed", async () => {
    const { renderer, show } = mountSlot()
    await show(conversation('s-a', RUNNING))
    openStrip(renderer)
    expect(stripRows(renderer)).toHaveLength(1)
    await show(conversation('s-b', RUNNING))
    expect(stripRows(renderer)).toHaveLength(0)
  })

  it('gives the strip and the cards of one conversation their own keys', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { show } = mountSlot()
    await show(conversation('s-a', RUNNING))
    const duplicateKeys = consoleError.mock.calls.filter((call) =>
      String(call[0]).includes('same key')
    )
    consoleError.mockRestore()
    expect(duplicateKeys).toEqual([])
  })
})

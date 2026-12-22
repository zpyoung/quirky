import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { MobileSessionHeader } from './MobileSessionHeader'
import { forgetMobileHostAgents, publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'
import { MobileHostIdContext } from './use-mobile-plugin-agent'
import type { MobileSessionController } from './use-mobile-session-controller'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

vi.mock('react-native', () => ({ Pressable: 'Pressable', Text: 'Text', View: 'View' }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }))
vi.mock('react-native-gesture-handler', () => {
  const pan = {
    runOnJS: () => pan,
    activeOffsetX: () => pan,
    failOffsetY: () => pan,
    onEnd: () => pan
  }
  return { Gesture: { Pan: () => pan }, GestureDetector: 'GestureDetector' }
})
vi.mock('lucide-react-native', () => ({
  ChevronLeft: 'ChevronLeft',
  MoreHorizontal: 'MoreHorizontal',
  PanelLeftOpen: 'PanelLeftOpen',
  PanelRight: 'PanelRight'
}))
vi.mock('./MobileSessionHeaderIconButton', () => ({
  MobileSessionHeaderIconButton: 'HeaderIconButton'
}))
vi.mock('../components/StatusDot', () => ({ StatusDot: 'StatusDot' }))
vi.mock('./mobile-session-styles', () => ({ styles: {} }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

// Only what the header draws from.
const controller: MobileSessionController = Object.assign(Object.create(null), {
  visibleTabs: [
    { type: 'agent-session', id: 't1', title: '', agent: AGENT, chatProvider: true, isActive: true }
  ],
  activeSessionTabId: 't1',
  connState: 'connected'
})

let renderer: ReactTestRenderer | null = null

const texts = () =>
  renderer!.root.findAll((node) => String(node.type) === 'Text').map((node) => node.props.children)

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  forgetMobileHostAgents()
})

describe("an untitled plugin chat's header", () => {
  it('takes the name its host gives the agent while the chat is open', () => {
    act(() => {
      renderer = create(
        createElement(
          MobileHostIdContext.Provider,
          { value: 'host-1' },
          createElement(MobileSessionHeader, {
            controller,
            backInRail: false,
            tabsOpen: false,
            setTabsOpen: vi.fn()
          })
        )
      )
    })
    expect(texts()).toContain(`Chat · ${AGENT}`)

    act(() =>
      publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: 'Pi-Bolt' })])
    )
    expect(texts()).toContain('Chat · Pi-Bolt')
  })
})

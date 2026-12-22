import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { MobileSessionTabsSidebar } from './MobileSessionTabsSidebar'
import { forgetMobileHostAgents, publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'
import { MobileHostIdContext } from './use-mobile-plugin-agent'
import type { MobileSessionController } from './use-mobile-session-controller'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({ default: 'Swipeable' }))
vi.mock('lucide-react-native', () => ({
  Folder: 'Folder',
  GitBranch: 'GitBranch',
  ListChecks: 'ListChecks',
  Plus: 'Plus',
  X: 'X'
}))
vi.mock('./QuickCommandsTabButton', () => ({ QuickCommandsTabButton: 'QuickCommands' }))
vi.mock('./MobileSessionHeaderIconButton', () => ({
  MobileSessionHeaderIconButton: 'HeaderIconButton'
}))
vi.mock('./MobileSessionTabMark', () => ({ MobileSessionTabMark: 'TabMark' }))
vi.mock('../hooks/use-now', () => ({ useNow: () => 0 }))
vi.mock('../components/AgentStateDot', () => ({ AgentStateDot: 'AgentStateDot' }))
vi.mock('../theme/themed-styles', () => ({ themedStyleSheet: (create: () => unknown) => create() }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))
vi.mock('../platform/use-reduced-motion', () => ({ useReducedMotionEnabled: () => true }))

// Only what the sidebar draws from.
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

const rename = (displayName: string) =>
  act(() => publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName })]))

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  forgetMobileHostAgents()
})

describe('an untitled plugin chat in the tab sidebar', () => {
  it('takes the name its host gives the agent while the sidebar is open', () => {
    act(() => {
      renderer = create(
        createElement(
          MobileHostIdContext.Provider,
          { value: 'host-1' },
          createElement(MobileSessionTabsSidebar, { controller, onClose: vi.fn(), docked: true })
        )
      )
    })
    expect(texts()).toContain(`Chat · ${AGENT}`)

    rename('Pi-Bolt')
    expect(texts()).toContain('Chat · Pi-Bolt')
    rename('Pi-Bolt 2')
    expect(texts()).toContain('Chat · Pi-Bolt 2')
  })
})

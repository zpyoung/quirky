import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import { WorktreeAgentRow } from './WorktreeAgentRow'
import { WorktreeAgentSummary } from './WorktreeAgentSummary'

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({ ChevronDown: 'ChevronDown', ChevronRight: 'ChevronRight' }))
vi.mock('./AgentStateDot', () => ({ AgentStateDot: () => null }))
vi.mock('./MobileAgentIcon', () => ({
  MobileAgentIcon: ({ agentId }: { agentId: string }) =>
    createElement('TerminalAgentIcon', { agentId }),
  MobileChatAgentIcon: ({ engine }: { engine: string | null }) =>
    createElement('ChatAgentIcon', { engine })
}))

function agent(overrides: Partial<RuntimeWorktreeAgentRow>): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab:leaf',
    parentPaneKey: null,
    state: 'done',
    agentType: 'claude',
    prompt: 'Show usage by day',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

describe('agent rows with a Chat identity', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function render(element: ReturnType<typeof createElement>): ReactTestRenderer {
    act(() => {
      renderer = create(element)
    })
    return renderer!
  }

  const icons = (tree: ReactTestRenderer, type: 'ChatAgentIcon' | 'TerminalAgentIcon') =>
    tree.root.findAll((node) => String(node.type) === type)

  const row = (agentRow: RuntimeWorktreeAgentRow) =>
    createElement(WorktreeAgentRow, { agent: agentRow, depth: 0, now: 2_000, unvisited: false })
  const summary = (agents: RuntimeWorktreeAgentRow[]) =>
    createElement(WorktreeAgentSummary, { agents, expanded: false, now: 2_000, onToggle: () => {} })

  it('draws a chat row with the engine badge when the host marks it', () => {
    const tree = render(row(agent({ chatProvider: true })))
    expect(icons(tree, 'ChatAgentIcon')[0]!.props.engine).toBe('claude')
    expect(icons(tree, 'TerminalAgentIcon')).toHaveLength(0)
  })

  it('reads the engine from a row the host rewrote to chat', () => {
    const tree = render(
      row(agent({ chatProvider: true, agentType: 'chat', engine: 'codex', model: 'gpt-5' }))
    )
    expect(icons(tree, 'ChatAgentIcon')[0]!.props.engine).toBe('codex')
  })

  it('keeps a terminal agent on its own icon', () => {
    const tree = render(row(agent({})))
    expect(icons(tree, 'TerminalAgentIcon')[0]!.props.agentId).toBe('claude')
    expect(icons(tree, 'ChatAgentIcon')).toHaveLength(0)
  })

  it('draws the summary chip of a chat with the same badge', () => {
    const tree = render(
      summary([agent({ chatProvider: true }), agent({ paneKey: 'other:leaf', agentType: 'codex' })])
    )
    expect(icons(tree, 'ChatAgentIcon')[0]!.props.engine).toBe('claude')
    expect(icons(tree, 'TerminalAgentIcon')[0]!.props.agentId).toBe('codex')
  })
})

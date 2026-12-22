// @vitest-environment happy-dom

import type { ReactNode } from 'react'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  recordHostPluginAgents,
  resetPluginAgentDirectoryForTests
} from '@/lib/plugin-agent-directory'
import type { AgentSessionCapabilities } from '../../../../shared/agent-session-capabilities'
import { chatIdentity } from '../../../../shared/chat-provider'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import SortableTab from './SortableTab'

vi.mock('@/store', () => {
  const state = {
    unreadTerminalTabs: {},
    unreadAgentCompletionPanes: {},
    agentStatusByPaneKey: {},
    agentStatusEpoch: 0,
    runtimePaneTitlesByTabId: {},
    ptyIdsByTabId: {},
    terminalLayoutsByTabId: {},
    keybindings: {}
  }
  return { useAppStore: (selector: (held: typeof state) => unknown) => selector(state) }
})
vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn() })
}))
vi.mock('./TabHoverCard', () => ({
  TabHoverCard: ({ programName, children }: { programName: string; children: ReactNode }) => (
    <>
      <p data-testid="program">{programName}</p>
      {children}
    </>
  )
}))
vi.mock('./TerminalTabLeadingIcon', () => ({ TerminalTabLeadingIcon: () => null }))
vi.mock('./SortableTabContextMenu', () => ({ SortableTabContextMenu: () => null }))

const AGENT = 'board-agent-p0123456789'

const CAPABILITIES: AgentSessionCapabilities = {
  rewind: false,
  compact: false,
  contextUsage: false,
  imagePrompts: false,
  steering: 'queue',
  approvalEnforcement: 'quirky'
}

function drawChatTab(engine: StructuredAgentId, executionHostId: ExecutionHostId): void {
  render(
    <SortableTab
      tab={{ id: 'tab-1', worktreeId: 'wt-1', title: 'Chat', customTitle: null, color: null }}
      agent={null}
      chat={chatIdentity(engine)}
      nativeChat={{ sessionId: 'session-1', agent: engine, executionHostId }}
      unifiedTabId="unified-1"
      groupId="group-1"
      tabCount={1}
      hasTabsToRight={false}
      hasTabsToLeft={false}
      isActive
      isPinned={false}
      isExpanded={false}
      onActivate={vi.fn()}
      onClose={vi.fn()}
      onCloseOthers={vi.fn()}
      onCloseToRight={vi.fn()}
      onCloseToLeft={vi.fn()}
      onSetCustomTitle={vi.fn()}
      onSetTabColor={vi.fn()}
      onTogglePin={vi.fn()}
      onToggleExpand={vi.fn()}
      dragData={{
        kind: 'tab',
        worktreeId: 'wt-1',
        groupId: 'group-1',
        unifiedTabId: 'unified-1',
        visibleTabId: 'tab-1',
        tabType: 'terminal',
        label: 'Chat'
      }}
    />
  )
}

beforeEach(() => {
  localStorage.clear()
  resetPluginAgentDirectoryForTests()
  recordHostPluginAgents('local', [
    { agent: AGENT, capabilities: CAPABILITIES, displayName: 'Board here' }
  ])
  recordHostPluginAgents('runtime:env-1', [
    { agent: AGENT, capabilities: CAPABILITIES, displayName: 'Board on the server' }
  ])
})
afterEach(cleanup)

describe('a chat tab’s hover card', () => {
  it.each([
    ['local', 'Chat · Board here'],
    ['runtime:env-1', 'Chat · Board on the server']
  ] as const)('names a plugin agent as %s lists it', (executionHostId, label) => {
    drawChatTab(AGENT, executionHostId)
    expect(screen.getByTestId('program')).toHaveTextContent(label)
  })

  it('names a built-in agent as before', () => {
    drawChatTab('codex', 'runtime:env-1')
    expect(screen.getByTestId('program').textContent).toBe('Chat · Codex')
  })
})

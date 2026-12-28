import { describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { panelLaunchTarget } from './plugin-panel-session-reader'
import type { OpenSession, SessionTerminal } from './plugin-session-inventory'
import type { PluginChatSession } from './plugin-session-runtime'

const noScope = { worktreeIds: [], folderIds: [] }

const floatingTerminal: OpenSession = {
  row: {
    sessionId: 'term-1',
    workspaceId: 'lab.home:folder:notes',
    workspaceName: 'notes',
    agent: 'claude',
    title: 'Agent',
    state: 'idle',
    unavailable: null
  },
  address: 'term-1',
  offline: false,
  pane: { tabId: 'tab-1', leafId: 'leaf-1' }
}

const terminals: SessionTerminal[] = [
  {
    handle: 'term-1',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    worktreePath: '/profile/plugin-workspaces/lab.home/notes',
    title: 'Agent',
    writable: true
  }
]

describe('panelLaunchTarget', () => {
  it('shows a plugin-folder terminal on the floating workspace its pane sits in', () => {
    expect(panelLaunchTarget(floatingTerminal, terminals, [], noScope)).toEqual({
      kind: 'session',
      workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
      surface: { kind: 'terminal', tabId: 'tab-1', leafId: 'leaf-1' }
    })
  })

  it('shows a launched chat on the workspace its tab sits in', () => {
    const chatSession: OpenSession = {
      ...floatingTerminal,
      row: { ...floatingTerminal.row, sessionId: 'chat-9' },
      pane: 'chat'
    }
    const chats: PluginChatSession[] = [
      {
        sessionId: 'chat-9',
        workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
        agent: 'claude',
        name: null,
        open: true,
        running: true,
        state: 'idle'
      }
    ]
    expect(panelLaunchTarget(chatSession, [], chats, noScope)).toEqual({
      kind: 'session',
      workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
      surface: { kind: 'chat', sessionId: 'chat-9' }
    })
  })

  it('keeps a folder workspace key for a terminal in a granted folder', () => {
    const folderTerminals: SessionTerminal[] = [{ ...terminals[0], worktreeId: 'folder:notes' }]
    expect(
      panelLaunchTarget(floatingTerminal, folderTerminals, [], {
        worktreeIds: [],
        folderIds: ['notes']
      })
    ).toMatchObject({ workspaceId: 'folder:notes' })
  })

  it('answers null for a pane-less launch, so nothing is guessed at', () => {
    expect(
      panelLaunchTarget({ ...floatingTerminal, pane: null }, terminals, [], noScope)
    ).toBeNull()
  })

  it('answers null when the pane has gone stale', () => {
    expect(panelLaunchTarget(floatingTerminal, [], [], noScope)).toBeNull()
  })
})

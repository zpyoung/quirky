import { act } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { describe, expect, it, vi } from 'vitest'
import { SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY } from '../../../src/shared/protocol-version'
import { SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY } from '../../../src/shared/session-tabs-runtime-capabilities'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { MobileSessionTab } from './mobile-session-route-types'
import {
  createTerminal,
  mountTerminalCreate,
  terminalCreateScope,
  type TerminalCreateScope
} from './session-terminal-create.test-fixture'
import { useMobileNativeChatActiveResolution } from './use-mobile-native-chat-active-resolution'
import { useMobileSessionTerminalCreateActions } from './use-mobile-session-terminal-create-actions'

vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return { useFocusEffect: (callback: () => () => void) => useEffect(callback, [callback]) }
})

const CHAT_TAB: MobileSessionTab = {
  type: 'agent-session',
  id: 'chat-tab',
  title: 'Chat',
  sessionId: 'chat-1',
  agent: 'claude',
  isActive: true
}
const SOURCE_FORK = { sourceChatFork: { sessionId: 'chat-1', agent: 'claude' } }

function terminalCreated(): RpcResponse {
  return rpcOk({
    tab: {
      type: 'terminal',
      id: 'terminal-tab-1',
      title: 'Codex',
      terminal: 'terminal-1',
      isActive: true
    }
  })
}

function replyingScope(...replies: RpcResponse[]) {
  return terminalCreateScope(rpcTestClient(replies))
}

function forkScope(client = rpcTestClient([terminalCreated()])) {
  const scope = terminalCreateScope(client, [SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY])
  scope.sessionTabsRef.current = [CHAT_TAB]
  return scope
}

describe('mobile + Codex tab creation routing', () => {
  it('opens a terminal for a bare agent row on a host without agent.launch, never a chat', async () => {
    const scope = replyingScope(terminalCreated())
    await createTerminal(scope, 'codex')

    expect(scope.client.sendRequest).toHaveBeenCalledTimes(1)
    expect(scope.client.sendRequest).toHaveBeenCalledWith(
      'session.tabs.createTerminal',
      expect.objectContaining({ worktree: 'id:workspace-1', agent: 'codex' })
    )
    expect(scope.client.sendRequest).not.toHaveBeenCalledWith(
      'agentSession.createSupport',
      expect.anything()
    )
    expect(scope.setActiveSessionTabId).toHaveBeenCalledWith('terminal-tab-1')
    expect(scope.nativeChatController.setTabView).not.toHaveBeenCalled()
  })

  it('keeps prompted Codex launches on the legacy terminal path', async () => {
    const scope = replyingScope(terminalCreated(), rpcOk({ send: { accepted: true } }))
    await createTerminal(scope, 'codex', { initialPrompt: 'Inspect this diff' })

    expect(scope.client.sendRequest).toHaveBeenCalledWith(
      'session.tabs.createTerminal',
      expect.objectContaining({ agent: 'codex' })
    )
    expect(scope.client.sendRequest).not.toHaveBeenCalledWith(
      'agentSession.createSupport',
      expect.anything()
    )
  })

  // The host names the cause (pty exhaustion, disabled agent); a generic message is a dead end.
  it.each([
    [
      'surfaces the host reason instead of a generic terminal-create error',
      'Your system cannot allocate any more pty devices.',
      'Your system cannot allocate any more pty devices.'
    ],
    [
      'falls back to the generic message when the host gives no reason',
      '',
      'Failed to create terminal'
    ]
  ])('%s', async (_name, hostMessage, shown) => {
    const scope = replyingScope(rpcFail(hostMessage, 'runtime_error'))
    await createTerminal(scope)

    expect(scope.setCreateError).toHaveBeenCalledWith(shown)
  })
})

describe('phone chat CLI fork creation owner', () => {
  it('lands the CLI fork in terminal under a chat default, retaining later user choices', async () => {
    const stored = new Map([['quirky:defaultSessionView', 'chat']])
    vi.mocked(AsyncStorage.getItem).mockImplementation(async (key) => stored.get(key) ?? null)
    vi.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
      stored.set(key, value)
    })
    const scope = forkScope()
    scope.hostCapabilities.push(SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY)
    scope.setActiveSessionTabId.mockImplementation((id: string) => {
      scope.activeSessionTabId = id
    })
    const useForkHarness = () => {
      const resolution = useMobileNativeChatActiveResolution({
        ...scope,
        activeSessionTab: { type: 'terminal', launchAgent: 'claude' },
        nativeChatTranscriptIsLocalReadable: true
      })
      scope.nativeChatController.setTabView.mockImplementation(resolution.setTabView)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope carries every member handleCreateTerminal reads; a missing one throws on use.
      const actions = useMobileSessionTerminalCreateActions(scope as never)
      return { actions, resolution }
    }
    let hook = await mountHookAsync(useForkHarness, undefined)
    expect(hook.current.resolution.showNativeChat).toBe(true)

    await act(async () => {
      await hook.current.actions.handleCreateTerminal(undefined, SOURCE_FORK)
    })
    expect(scope.setActiveSessionTabId).toHaveBeenCalledWith('terminal-tab-1')
    expect(scope.setSessionTabs).not.toHaveBeenCalled()
    expect(hook.current.resolution.showNativeChat).toBe(false)

    hook.unmount()
    hook = await mountHookAsync(useForkHarness, undefined)
    expect(hook.current.resolution.showNativeChat).toBe(false)
    await act(async () => {
      hook.current.resolution.toggleTabChatView('terminal-tab-1')
    })
    expect(hook.current.resolution.showNativeChat).toBe(true)
    expect(hook.current.resolution.isTabChatView('ordinary-tab')).toBe(true)
  })

  it('reports a busy create before sending the chat intent', async () => {
    const scope = forkScope(rpcTestClient([]))
    scope.creatingTerminalRef.current = 'other-create'

    expect(await createTerminal(scope, undefined, SOURCE_FORK)).toBe('busy')
    expect(scope.nativeChatController.setTabView).not.toHaveBeenCalled()
    expect(scope.client.sendRequest).not.toHaveBeenCalled()
    expect(scope.showToast).toHaveBeenCalledWith(expect.stringContaining('Another terminal'), 3000)
  })

  it('does not apply an old route reply after navigating to another workspace', async () => {
    const reply = deferredPromise<RpcResponse>()
    const scope = forkScope(rpcTestClient(() => reply.promise))
    const hook = await mountTerminalCreate(scope)
    let pending: Promise<unknown> | undefined
    await act(async () => {
      pending = hook.current.handleCreateTerminal(undefined, SOURCE_FORK)
    })
    expect(scope.client.sendRequest).toHaveBeenCalledWith(
      'session.tabs.createTerminal',
      expect.objectContaining({ sourceChatFork: { sessionId: 'chat-1' } }),
      { timeoutMs: 120_000 }
    )
    scope.worktreeId = 'workspace-2'
    scope.sessionTabsRef.current = []
    await hook.rerenderAsync(undefined)
    await act(async () => {
      reply.resolve(terminalCreated())
      await pending
    })
    expect(scope.nativeChatController.setTabView).not.toHaveBeenCalled()
    expect(scope.unsubscribeTerminal).not.toHaveBeenCalled()
    expect(scope.setActiveSessionTabId).not.toHaveBeenCalled()
    expect(scope.subscribeToTerminal).not.toHaveBeenCalled()
    expect(scope.creatingTerminalRef.current).toBeNull()
  })
})

describe('optimistic placement of a created tab', () => {
  async function createPlaced(capabilities: string[], activeTabId = 'existing-tab') {
    const scope = terminalCreateScope(rpcTestClient([terminalCreated()]), capabilities)
    scope.activeSessionTabId = activeTabId
    await createTerminal(scope)
    return scope
  }

  function tabIdsAfterCreate(
    scope: TerminalCreateScope,
    prior: { id: string; parentTabId?: string }[]
  ): string[] {
    const updater = scope.setSessionTabs.mock.calls.at(-1)?.[0]
    if (!updater) {
      throw new Error('Expected a session tab updater')
    }
    return updater(prior).map((tab) => tab.id)
  }

  const grouped = [SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY]

  it('paints the created tab after the anchor it asked the host for, not at the end', async () => {
    const scope = await createPlaced(grouped)

    expect(scope.client.sendRequest).toHaveBeenCalledWith(
      'session.tabs.createTerminal',
      expect.objectContaining({ afterTabId: 'existing-tab' })
    )
    expect(scope.setSessionTabs).toHaveBeenCalled()
    // Painting in another slot than the host splices into makes the tab jump on the next snapshot.
    expect(tabIdsAfterCreate(scope, [{ id: 'existing-tab' }, { id: 'trailing-tab' }])).toEqual([
      'existing-tab',
      'terminal-tab-1',
      'trailing-tab'
    ])
  })

  it('paints after the active split parent, matching headed host placement', async () => {
    const scope = await createPlaced(grouped, 'existing-tab::left')

    expect(
      tabIdsAfterCreate(scope, [
        { id: 'existing-tab::left', parentTabId: 'existing-tab' },
        { id: 'existing-tab::right', parentTabId: 'existing-tab' },
        { id: 'trailing-tab' }
      ])
    ).toEqual(['existing-tab::left', 'existing-tab::right', 'terminal-tab-1', 'trailing-tab'])
  })

  it('waits for an older host snapshot instead of guessing its placement', async () => {
    const scope = await createPlaced([], 'existing-tab::left')

    expect(scope.setSessionTabs).not.toHaveBeenCalled()
    expect(scope.pendingSelectionRef.current).toEqual({
      kind: 'terminal',
      handle: 'terminal-1',
      tabId: 'terminal-tab-1'
    })
    expect(scope.subscribeToTerminal).toHaveBeenCalledWith('terminal-1')
  })

  it.each([
    [
      'appends when the anchor is not in the client list, matching the host fallback',
      ['unrelated-tab'],
      ['unrelated-tab', 'terminal-tab-1']
    ],
    [
      'leaves the list alone when the host snapshot already placed the tab',
      ['existing-tab', 'terminal-tab-1', 'trailing-tab'],
      ['existing-tab', 'terminal-tab-1', 'trailing-tab']
    ]
  ])('%s', async (_name, prior, expected) => {
    const scope = await createPlaced(grouped)

    expect(
      tabIdsAfterCreate(
        scope,
        prior.map((id) => ({ id }))
      )
    ).toEqual(expected)
  })
})

import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { projectStructuredItemToNativeChat } from '../../../src/shared/structured-agent-session-projection'
import { WorkspaceExecutionHostContext } from '../navigation/workspace-execution-host'
import type { RpcClient } from '../transport/rpc-client'
import { WorkspaceServerContext } from '../transport/workspace-server-context'
import {
  forgetMobileHostAgents,
  mobilePluginAgentName,
  publishMobileHostAgentRows
} from './mobile-host-agent-directory'
import { mobileHarnessRows } from './mobile-native-chat-harness-switch'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'
import { namePluginAgentsInSwitchItems } from './mobile-plugin-agent-transcript-names'
import { getMobileSessionTabTitle } from './mobile-terminal-tab-agent'
import { useMobileHostAgentFeed } from './use-mobile-host-agent-feed'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => {}) }
}))

const AGENT = 'pi-bolt-p0123456789'

beforeEach(() => {
  forgetMobileHostAgents()
  publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: 'Pi-Bolt' })])
  publishMobileHostAgentRows('host-2', [pluginAgentRow(AGENT, { displayName: 'Pi-Bolt Nightly' })])
})

describe("a chat's agent names", () => {
  it("come from the chat's host in its switch rows", () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only these fields of a switch item.
    const item = {
      itemId: 'switch:1',
      observedAt: 1,
      revision: 1,
      body: { kind: 'switch', fromAgent: 'claude', toAgent: AGENT }
    } as unknown as AgentJournalRenderItem
    const [named] = namePluginAgentsInSwitchItems([item], 'host-2')
    expect(projectStructuredItemToNativeChat(named!)?.blocks).toEqual([
      { type: 'text', text: 'Switched Claude → Pi-Bolt Nightly' }
    ])
  })

  it("come from the chat's host in its engine list", () => {
    const [row] = mobileHarnessRows({
      agentHostId: 'host-2',
      hostName: 'studio',
      currentAgent: 'claude',
      entries: [
        { agent: AGENT, availability: null, defaultModelLabel: null, lastUsedModelLabel: null }
      ]
    })
    expect(row?.label).toBe('Pi-Bolt Nightly')
  })

  it("come from the chat's host in its tab title", () => {
    const tab = {
      type: 'agent-session' as const,
      id: 'tab-1',
      sessionId: 'session-1',
      agent: AGENT,
      chatProvider: true as const,
      title: '',
      isActive: true
    }
    expect(getMobileSessionTabTitle(tab, 'host-2')).toContain('Pi-Bolt Nightly')
  })

  it("keep a relayed server's agents apart from the paired desktop's", async () => {
    const client: RpcClient = {
      sendRequest: async () => ({
        id: 'rpc-1',
        ok: true,
        result: { agents: [pluginAgentRow(AGENT, { displayName: 'Server Pi-Bolt' })] },
        _meta: { runtimeId: 'runtime-1' }
      }),
      subscribe: (_method, _params, listener) => {
        listener({ type: 'availability', agents: [], rosterRevision: 1 })
        return () => {}
      },
      updateTerminalSubscriptionViewport: () => {},
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => null,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {}
    }
    function Probe(): null {
      useMobileHostAgentFeed(client, 'host-1', true)
      return null
    }
    await act(async () => {
      create(
        createElement(
          WorkspaceExecutionHostContext.Provider,
          { value: 'runtime:server-1' },
          createElement(
            WorkspaceServerContext.Provider,
            { value: { client, state: 'connected' } },
            createElement(Probe)
          )
        )
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('Pi-Bolt')
  })
})

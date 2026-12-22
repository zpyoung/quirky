// @vitest-environment happy-dom

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatIdentityLabel } from '../../../shared/chat-provider'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'

const callRuntimeRpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc }))

import {
  loadHostStructuredAgents,
  noteHostStructuredAgentsRevision,
  resetHostStructuredAgentsForTests
} from '@/runtime/host-structured-agents'
import { pluginAgentPresentation } from './plugin-agent-directory'
import { structuredAgentLabel } from './structured-agent-session-launch-label'
import { ChatProviderIcon, getAgentLabel } from './agent-catalog'
import { AgentTypeIcon } from './agent-type-icon'
import { PluginAgentIcon } from './plugin-agent-icon'
import { TerminalTabLeadingIcon } from '@/components/tab-bar/TerminalTabLeadingIcon'
import { chatRowHint } from '@/components/tab-bar/tab-agent-row-presentation'
import { chatIdentity } from '../../../shared/chat-provider'

const AGENT = 'pi-bolt-p0123456789'
const ICON = 'data:image/png;base64,AAAA'
const HOST_CAPABILITIES = [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]
const row = (displayName: string) => ({ agent: AGENT, capabilities: {}, displayName, icon: ICON })

beforeEach(() => {
  localStorage.clear()
  resetHostStructuredAgentsForTests()
  callRuntimeRpc.mockReset()
})

describe("a plugin agent's name and icon", () => {
  it('are the ones its host listed, per host', async () => {
    callRuntimeRpc.mockResolvedValueOnce({ agents: [row('Pi-Bolt')] })
    await loadHostStructuredAgents('local', HOST_CAPABILITIES, null)
    callRuntimeRpc.mockResolvedValueOnce({ agents: [row('Pi-Bolt Server')] })
    await loadHostStructuredAgents('runtime:env-1', HOST_CAPABILITIES, 'runtime-1')

    expect(pluginAgentPresentation(AGENT, 'local')).toEqual({ name: 'Pi-Bolt', iconUrl: ICON })
    expect(pluginAgentPresentation(AGENT, 'runtime:env-1').name).toBe('Pi-Bolt Server')
  })

  it('is the stored name once the host stops listing the agent, else the id’s readable part', async () => {
    expect(pluginAgentPresentation(AGENT, 'local')).toEqual({ name: 'pi-bolt' })
    callRuntimeRpc.mockResolvedValueOnce({ agents: [row('Pi-Bolt')] })
    await loadHostStructuredAgents('local', HOST_CAPABILITIES, null)
    callRuntimeRpc.mockResolvedValueOnce({ agents: [] })
    await noteHostStructuredAgentsRevision('local', HOST_CAPABILITIES, null, 2)

    expect(pluginAgentPresentation(AGENT, 'local')).toEqual({ name: 'Pi-Bolt' })
  })

  it('is what every label says, while built-ins keep theirs', async () => {
    callRuntimeRpc.mockResolvedValueOnce({ agents: [row('Pi-Bolt')] })
    await loadHostStructuredAgents('local', HOST_CAPABILITIES, null)

    expect(structuredAgentLabel(AGENT)).toBe('Pi-Bolt')
    expect(getAgentLabel(AGENT)).toBe('Pi-Bolt')
    expect(formatAgentTypeLabel(AGENT)).toBe('Pi-Bolt')
    expect(chatIdentityLabel({ engine: AGENT })).toBe('Chat · Pi-Bolt')
    expect(structuredAgentLabel('claude')).toBe('Claude')
    expect(formatAgentTypeLabel('codex')).toBe('Codex')
  })
})

describe('a plugin agent two hosts list differently', () => {
  const OTHER_ICON = 'data:image/png;base64,BBBB'

  it("is drawn and named as the chat's host lists it", async () => {
    callRuntimeRpc.mockResolvedValueOnce({ agents: [row('Pi-Bolt')] })
    await loadHostStructuredAgents('local', HOST_CAPABILITIES, null)
    callRuntimeRpc.mockResolvedValueOnce({
      agents: [{ ...row('Pi-Bolt Server'), icon: OTHER_ICON }]
    })
    await loadHostStructuredAgents('runtime:env-1', HOST_CAPABILITIES, 'runtime-1')

    for (const [executionHostId, icon] of [
      ['local', ICON],
      ['runtime:env-1', OTHER_ICON]
    ]) {
      for (const element of [
        createElement(PluginAgentIcon, { agent: AGENT, executionHostId }),
        createElement(AgentTypeIcon, { agentType: AGENT, executionHostId }),
        createElement(ChatProviderIcon, { engine: AGENT, executionHostId }),
        createElement(TerminalTabLeadingIcon, {
          agent: null,
          chat: chatIdentity(AGENT),
          executionHostId,
          activityStatus: 'inactive',
          shell: undefined,
          showUnreadActivity: false,
          isActive: true
        })
      ]) {
        expect(renderToStaticMarkup(element)).toContain(icon)
      }
    }
    expect(chatRowHint({ kind: 'chat', engine: AGENT, executionHostId: 'runtime:env-1' })).toBe(
      'Pi-Bolt Server'
    )
  })
})

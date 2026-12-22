import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { projectStructuredItemToNativeChat } from '../../../src/shared/structured-agent-session-projection'
import { forgetMobileHostAgents, publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'
import { namePluginAgentsInSwitchItems } from './mobile-plugin-agent-transcript-names'

const AGENT = 'pi-bolt-p0123456789'

function switchItem(fromAgent: string, toAgent: string): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only these fields of a switch item.
  return {
    itemId: `switch:${fromAgent}:${toAgent}`,
    observedAt: 1,
    revision: 1,
    body: { kind: 'switch', fromAgent, toAgent }
  } as unknown as AgentJournalRenderItem
}

beforeEach(() => {
  forgetMobileHostAgents()
  publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: 'Pi-Bolt' })])
})

describe('switch rows naming a plugin agent', () => {
  it('reads the name where the id would show', () => {
    const [named] = namePluginAgentsInSwitchItems([switchItem('claude', AGENT)])
    expect(projectStructuredItemToNativeChat(named!)?.blocks).toEqual([
      { type: 'text', text: 'Switched Claude → Pi-Bolt' }
    ])
  })

  it.each(['claude', 'unknown', 'codex'])('shows the host’s name %s exactly', (name) => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: name })])
    const [named] = namePluginAgentsInSwitchItems([switchItem('claude', AGENT)])
    expect(projectStructuredItemToNativeChat(named!)?.blocks).toEqual([
      { type: 'text', text: `Switched Claude → ${name}` }
    ])
  })

  it('leaves a transcript of built-in agents as it was', () => {
    const items = [switchItem('claude', 'codex')]
    expect(namePluginAgentsInSwitchItems(items)).toBe(items)
  })
})

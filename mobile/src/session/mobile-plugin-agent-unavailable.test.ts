import { describe, expect, it } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../src/shared/agent-session-agent-availability'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { mobilePluginAgentUnavailable } from './mobile-plugin-agent-unavailable'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

function reasonFor(
  row: Omit<AgentSessionAgentAvailability, 'agent'> | null,
  listed: readonly string[] | null = [AGENT]
) {
  return mobilePluginAgentUnavailable({
    agent: AGENT,
    name: 'Pi-Bolt',
    hostName: 'studio',
    snapshot: {
      agents: listed ? new Map(listed.map((id) => [id, pluginAgentRow(id)])) : null,
      availability: row ? new Map([[AGENT, { agent: AGENT, ...row }]]) : new Map(),
      rosterChanges: 0
    }
  })
}

describe("why a plugin's agent can't run", () => {
  it('names a missing program and gives the install command', () => {
    expect(
      reasonFor({
        state: 'refused',
        detail: { kind: 'program-missing', install: 'brew install pi-bolt' }
      })
    ).toEqual({ reason: "Pi-Bolt isn't installed on studio.", install: 'brew install pi-bolt' })
  })

  it('names the found and supported versions', () => {
    expect(
      reasonFor({
        state: 'refused',
        detail: { kind: 'version-unsupported', found: '0.9.2', supported: '>=1.4.0 <2.0.0' }
      })
    ).toEqual({
      reason: "Pi-Bolt 0.9.2 isn't supported on studio. This plugin supports >=1.4.0 <2.0.0."
    })
  })

  it('words approval, a plugin that is off, and a refusal with no detail', () => {
    expect(reasonFor({ state: 'refused', detail: { kind: 'approval-needed' } })?.reason).toBe(
      'Pi-Bolt needs approval on studio.'
    )
    expect(reasonFor({ state: 'refused', detail: { kind: 'plugin-off' } }, [])?.reason).toBe(
      'The Pi-Bolt plugin is off on studio.'
    )
    expect(reasonFor({ state: 'refused' })?.reason).toBe("Pi-Bolt can't start on studio.")
  })

  it('reports an agent the host no longer lists', () => {
    expect(reasonFor(null, [])?.reason).toBe("Pi-Bolt isn't available on studio.")
  })

  it('claims nothing before the list is read, for an unanswered check or a running agent', () => {
    expect(reasonFor(null, null)).toBeNull()
    expect(reasonFor({ state: 'unknown' })).toBeNull()
    expect(reasonFor({ state: 'available' })).toBeNull()
  })

  it('never speaks for a built-in agent', () => {
    expect(
      mobilePluginAgentUnavailable({
        agent: 'claude',
        name: 'Claude',
        hostName: 'studio',
        snapshot: { agents: new Map(), availability: null, rosterChanges: 0 }
      })
    ).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../src/shared/agent-session-agent-availability'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { mobilePluginAgentUnavailable } from './mobile-plugin-agent-unavailable'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

function reasonFor(
  row: Omit<AgentSessionAgentAvailability, 'agent'> | null,
  listed: readonly string[] | null = [AGENT],
  hostName: string | null = 'studio'
) {
  return mobilePluginAgentUnavailable({
    agent: AGENT,
    name: 'Pi-Bolt',
    hostName,
    snapshot: {
      agents: listed ? new Map(listed.map((id) => [id, pluginAgentRow(id)])) : null,
      availability: row ? new Map([[AGENT, { agent: AGENT, ...row }]]) : new Map(),
      rosterChanges: 0
    }
  })
}

const version = (found?: string, supported?: string) => ({
  state: 'refused' as const,
  detail: { kind: 'version-unsupported' as const, found, supported }
})

describe("why a plugin's agent can't run", () => {
  it('names a missing program and gives the install command', () => {
    expect(
      reasonFor({
        state: 'refused',
        detail: { kind: 'program-missing', install: 'brew install pi-bolt' }
      })
    ).toEqual({ reason: 'Pi-Bolt isn’t installed on studio.', install: 'brew install pi-bolt' })
  })

  it('names the found and supported versions as the desktop footer does', () => {
    expect(reasonFor(version('0.9.2', '>=1.4.0 <2.0.0'))).toEqual({
      reason:
        'Pi-Bolt 0.9.2 on studio isn’t supported; this plugin needs 1.4.0 up to, but not including, 2.0.0.'
    })
    expect(reasonFor(version('0.9.2', '>=1.4.0'))?.reason).toBe(
      'Pi-Bolt 0.9.2 on studio isn’t supported; this plugin needs >=1.4.0.'
    )
    expect(reasonFor(version())?.reason).toBe('This version of Pi-Bolt on studio isn’t supported.')
  })

  it('says where to do what the phone can’t', () => {
    expect(reasonFor({ state: 'refused', detail: { kind: 'approval-needed' } })).toEqual({
      reason: 'Pi-Bolt needs your approval on studio before it can run.',
      remedy: 'To approve it, open Settings, Plugins on studio, or run quirky plugin approve there.'
    })
    expect(reasonFor({ state: 'refused', detail: { kind: 'plugin-off' } }, [])).toEqual({
      reason: 'The Pi-Bolt plugin is off or removed on studio.',
      remedy: 'To use it again, turn the plugin on in Settings, Plugins on studio.'
    })
  })

  it('words a refusal with no detail', () => {
    expect(reasonFor({ state: 'refused' })).toEqual({ reason: 'Pi-Bolt can’t start on studio.' })
  })

  it('reads an agent the host no longer lists as its plugin gone', () => {
    expect(reasonFor(null, [])?.reason).toBe('The Pi-Bolt plugin is off or removed on studio.')
    expect(reasonFor({ state: 'unknown' }, [])?.reason).toBe(
      'The Pi-Bolt plugin is off or removed on studio.'
    )
    expect(reasonFor({ state: 'available' }, [])).toBeNull()
  })

  it('leaves the host out of every sentence where its name is unknown', () => {
    const unnamed = (row: Parameters<typeof reasonFor>[0], listed: string[] = [AGENT]) =>
      reasonFor(row, listed, null)
    expect(unnamed({ state: 'refused', detail: { kind: 'program-missing' } })?.reason).toBe(
      'Pi-Bolt isn’t installed.'
    )
    expect(unnamed(version('0.9.2', '>=1.4.0'))?.reason).toBe(
      'Pi-Bolt 0.9.2 isn’t supported; this plugin needs >=1.4.0.'
    )
    expect(unnamed(version())?.reason).toBe('This version of Pi-Bolt isn’t supported.')
    expect(unnamed({ state: 'refused', detail: { kind: 'approval-needed' } })).toEqual({
      reason: 'Pi-Bolt needs your approval before it can run.',
      remedy:
        'To approve it, open Settings, Plugins on the computer running this chat, or run quirky plugin approve there.'
    })
    expect(unnamed(null, [])).toEqual({
      reason: 'The Pi-Bolt plugin is off or removed.',
      remedy:
        'To use it again, turn the plugin on in Settings, Plugins on the computer running this chat.'
    })
    expect(unnamed({ state: 'refused' })?.reason).toBe('Pi-Bolt can’t start.')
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

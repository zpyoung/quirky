import { describe, expect, it } from 'vitest'
import type { PluginHostService } from './PluginServiceEnvList'
import { diffPluginConsent } from './plugin-consent-diff'

function service(overrides: Partial<PluginHostService> = {}): PluginHostService {
  return {
    id: 'hub',
    command: 'node',
    args: ['server.js'],
    resolvedCommand: null,
    env: [{ name: 'HUB_TOKEN', source: 'unset', pattern: 'HUB_TOKEN' }],
    state: 'stopped',
    consecutiveFailures: 0,
    nextRetryAt: null,
    lastError: null,
    stderrTail: [],
    ...overrides
  }
}

const approved = {
  capabilities: ['service'],
  services: [{ id: 'hub', command: 'node', args: ['server.js'], env: ['HUB_TOKEN'] }]
}

describe('diffPluginConsent', () => {
  it('returns null without a snapshot', () => {
    expect(diffPluginConsent({ capabilities: [], consentSnapshot: null })).toBeNull()
  })

  it('reports nothing for an unchanged subject', () => {
    const diff = diffPluginConsent({
      capabilities: [{ kind: 'service', description: '' }],
      consentSnapshot: approved,
      services: [service()]
    })
    expect(diff?.hasChanges).toBe(false)
  })

  it('flags added capabilities, env patterns, and changed commands', () => {
    const diff = diffPluginConsent({
      capabilities: [
        { kind: 'service', description: '' },
        { kind: 'browser:open', description: '' }
      ],
      consentSnapshot: approved,
      services: [
        service({
          args: ['other.js'],
          env: [
            { name: 'HUB_TOKEN', source: 'unset', pattern: 'HUB_TOKEN' },
            { name: 'GITHUB_TOKEN', source: 'shell', pattern: 'GITHUB_TOKEN' }
          ]
        })
      ]
    })
    expect([...(diff?.newCapabilityKinds ?? [])]).toEqual(['browser:open'])
    expect([...(diff?.changedServiceIds ?? [])]).toEqual(['hub'])
    expect([...(diff?.newEnvPatterns.get('hub') ?? [])]).toEqual(['GITHUB_TOKEN'])
  })
})

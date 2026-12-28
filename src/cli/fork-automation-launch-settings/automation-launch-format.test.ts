import { describe, expect, it } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import { formatAutomationLaunchOverrides } from './automation-launch-format'
import { legacyLaunchOverrides } from '../../shared/fork-automation-launch-settings/legacy-launch-overrides.test-support'

describe('formatAutomationLaunchOverrides', () => {
  it('formats catalog labels without a retired raw-arguments field', () => {
    expect(
      formatAutomationLaunchOverrides({
        agentId: 'claude',
        launchOverrides: legacyLaunchOverrides({
          model: 'sonnet',
          optionValues: { effort: 'high' },
          agentArgs: '--verbose'
        })
      })
    ).toBe('claude · Sonnet · Effort: high')
  })

  it('names Pi-Bolt by its CLI name, not its registered hash', () => {
    expect(
      formatAutomationLaunchOverrides({
        agentId: PI_BOLT_AGENT_ID,
        launchOverrides: { model: 'provider/model-x', optionValues: { effort: 'high' } }
      })
    ).toBe('pi-bolt · provider/model-x · effort: high')
  })

  it('omits launch output when the override is empty', () => {
    expect(formatAutomationLaunchOverrides({ agentId: 'codex', launchOverrides: null })).toBeNull()
  })
})

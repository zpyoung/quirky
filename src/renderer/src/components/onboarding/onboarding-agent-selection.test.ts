import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import {
  PI_BOLT_ONBOARDING_SELECTION,
  onboardingAgentSelectionFromSettings,
  onboardingAgentSettingsUpdates
} from './onboarding-agent-selection'

const base = getDefaultSettings('/tmp/quirky-workspaces')
const piBoltDefault = {
  ...base,
  defaultTuiAgent: 'codex' as const,
  defaultAgentOpensChat: true,
  newChatEngine: { agent: PI_BOLT_AGENT_ID }
}

describe('onboarding agent selection', () => {
  it('reads a saved Pi-Bolt chat default ahead of the stale TUI default', () => {
    expect(onboardingAgentSelectionFromSettings(piBoltDefault)).toEqual(
      PI_BOLT_ONBOARDING_SELECTION
    )
    expect(onboardingAgentSelectionFromSettings({ ...base, defaultTuiAgent: 'codex' })).toBe(
      'codex'
    )
    expect(onboardingAgentSelectionFromSettings({ ...base, defaultTuiAgent: 'blank' })).toBeNull()
    expect(onboardingAgentSelectionFromSettings(null)).toBeNull()
  })

  it('writes the Pi-Bolt chat default only while this host can run it', () => {
    expect(onboardingAgentSettingsUpdates(base, PI_BOLT_ONBOARDING_SELECTION, true)).toEqual({
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID }
    })
    // Chat-only boundary: an unavailable Pi-Bolt is never persisted as the default, and never
    // falls back to writing a TUI default either.
    expect(
      onboardingAgentSettingsUpdates(piBoltDefault, PI_BOLT_ONBOARDING_SELECTION, false)
    ).toEqual({
      defaultTuiAgent: 'blank',
      defaultAgentOpensChat: false
    })
  })

  it('clears the Pi-Bolt chat default when a TUI or blank choice is visible instead', () => {
    expect(onboardingAgentSettingsUpdates(piBoltDefault, 'claude', true)).toEqual({
      defaultTuiAgent: 'claude',
      defaultAgentOpensChat: false
    })
    expect(onboardingAgentSettingsUpdates(base, 'claude', true)).toEqual({
      defaultTuiAgent: 'claude'
    })
  })
})

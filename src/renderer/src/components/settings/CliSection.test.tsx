// @vitest-environment happy-dom

import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSection } from './CliSection'

type CapturedPanelProps = {
  command: string
  installedCommand: string
  freshnessSkillName?: string
  getPrerequisiteStatus?: () => Promise<unknown>
  onBeforeOpenTerminal?: () => Promise<void>
}

const capturedPanel = vi.hoisted(
  (): {
    canUseLocalSkillFreshness: boolean
    props: CapturedPanelProps | null
    useInstalledAgentSkill: ReturnType<typeof vi.fn>
  } => ({
    canUseLocalSkillFreshness: true,
    props: null,
    useInstalledAgentSkill: vi.fn()
  })
)

vi.mock('@/hooks/useInstalledAgentSkills', () => ({
  GLOBAL_AGENT_SKILL_SOURCE_KINDS: ['global'],
  useInstalledAgentSkill: capturedPanel.useInstalledAgentSkill
}))

vi.mock('@/hooks/useActiveProjectSkillRuntime', () => ({
  useActiveProjectSkillRuntime: () => ({
    canUseLocalSkillFreshness: capturedPanel.canUseLocalSkillFreshness
  })
}))

capturedPanel.useInstalledAgentSkill.mockReturnValue({
  installed: false,
  loading: false,
  error: null,
  refresh: vi.fn()
})

afterEach(() => {
  cleanup()
  capturedPanel.canUseLocalSkillFreshness = true
  vi.unstubAllGlobals()
})

vi.mock('./AgentSkillSetupPanel', () => ({
  AgentSkillSetupPanel: function AgentSkillSetupPanel(props: CapturedPanelProps) {
    capturedPanel.props = props
    return <div data-testid="agent-skill-setup-panel" />
  }
}))

vi.mock('./CliRegistrationDialog', () => ({
  CliRegistrationDialog: function CliRegistrationDialog() {
    return null
  }
}))

describe('CliSection', () => {
  it('exposes freshness only for a resolved local host runtime', () => {
    renderToStaticMarkup(<CliSection currentPlatform="darwin" />)
    expect(capturedPanel.props?.freshnessSkillName).toBe('quirky-cli')

    capturedPanel.canUseLocalSkillFreshness = false
    renderToStaticMarkup(<CliSection currentPlatform="darwin" />)
    expect(capturedPanel.props?.freshnessSkillName).toBeUndefined()
  })
})

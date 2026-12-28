// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { projectAgentLaunchSettings } from '../../../../shared/agent-launch-settings'
import { getDefaultSettings } from '../../../../shared/constants'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { AgentLaunchSettingsCatalog } from './AgentLaunchSettingsCatalog'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

vi.mock('@/runtime/use-switchable-harnesses', () => ({
  useSwitchableHarnesses: () => [{ agent: PI_BOLT_AGENT_ID, state: 'available' }]
}))

vi.mock('@/hooks/useDetectedAgents', () => ({
  useDetectedAgents: () => ({
    detectedIds: ['claude', 'codex'],
    detectionFailed: false,
    isRefreshing: false,
    refresh: vi.fn()
  })
}))
vi.mock('./AgentDetectionCatalog', () => ({ AgentDetectionCatalog: () => null }))

afterEach(cleanup)

function renderCatalog(overrides: Partial<GlobalSettings>, hasLocal = true) {
  const settings = { ...getDefaultSettings('/tmp'), ...overrides }
  const mutate = vi.fn(async () => {})
  const updateSettings = vi.fn()
  render(
    <AgentLaunchSettingsCatalog
      settings={projectAgentLaunchSettings(settings)}
      mutate={mutate}
      detectionTarget={{ kind: 'local' }}
      hostName={null}
      renderPermissions={() => null}
      local={hasLocal ? { settings, updateSettings } : undefined}
    />
  )
  return { mutate, updateSettings }
}

function pill(label: string): HTMLElement {
  const button = screen.getByText(label).closest('button')
  if (!button) {
    throw new Error(`No default agent pill labelled ${label}`)
  }
  return button
}

describe('the default agent picker on this computer', () => {
  it('sets Pi-Bolt in one step without changing the terminal default', () => {
    const { mutate, updateSettings } = renderCatalog({ defaultTuiAgent: 'pi' })
    fireEvent.click(pill('Pi-Bolt'))
    expect(updateSettings).toHaveBeenCalledWith({
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID }
    })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('selects exactly one default when Pi-Bolt is already the preferred chat', () => {
    const { updateSettings } = renderCatalog({
      defaultTuiAgent: 'claude',
      defaultAgentOpensChat: true,
      newChatEngine: { agent: PI_BOLT_AGENT_ID }
    })
    expect(pill('Pi-Bolt').getAttribute('aria-pressed')).toBe('true')
    expect(pill('Chat').getAttribute('aria-pressed')).toBe('false')
    expect(pill('Claude').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(pill('Chat'))
    expect(updateSettings).toHaveBeenCalledWith({
      defaultAgentOpensChat: true,
      newChatEngine: undefined
    })
  })

  it('selects Chat without touching the stored default agent', () => {
    const { mutate, updateSettings } = renderCatalog({ defaultTuiAgent: 'claude' })
    fireEvent.click(pill('Chat'))
    expect(updateSettings).toHaveBeenCalledWith({ defaultAgentOpensChat: true })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('picking an agent sets it and turns the Chat default off', () => {
    const { mutate, updateSettings } = renderCatalog({
      defaultTuiAgent: 'claude',
      defaultAgentOpensChat: true
    })
    fireEvent.click(pill('Codex'))
    expect(mutate).toHaveBeenCalledWith({ type: 'default', agent: 'codex' })
    expect(updateSettings).toHaveBeenCalledWith({ defaultAgentOpensChat: false })
  })

  it('leaves the Chat default alone when it is already off', () => {
    const { mutate, updateSettings } = renderCatalog({ defaultTuiAgent: 'claude' })
    fireEvent.click(pill('Codex'))
    expect(mutate).toHaveBeenCalledWith({ type: 'default', agent: 'codex' })
    expect(updateSettings).not.toHaveBeenCalled()
  })
})

describe('the default agent picker on a paired host', () => {
  it('offers no Chat default, which is this computer’s setting', () => {
    renderCatalog({ defaultTuiAgent: 'claude' }, false)
    expect(screen.queryByText('Chat')).toBeNull()
  })
})

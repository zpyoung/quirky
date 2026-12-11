// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { AgentDefaultSetting } from './AgentDefaultSetting'

afterEach(cleanup)

function renderSetting(props: {
  defaultAgent: Parameters<typeof AgentDefaultSetting>[0]['defaultAgent']
  availableAgents?: readonly string[]
  chat?: Parameters<typeof AgentDefaultSetting>[0]['chat']
}) {
  const onSetDefault = vi.fn()
  const catalog = getAgentCatalog()
  render(
    <AgentDefaultSetting
      defaultAgent={props.defaultAgent}
      inventoryKnown
      enabledDetectedAgents={catalog.filter((agent) =>
        (props.availableAgents ?? ['claude', 'codex']).includes(agent.id)
      )}
      description="Defaults"
      chat={props.chat}
      onSetDefault={onSetDefault}
    />
  )
  return onSetDefault
}

function pill(label: string): HTMLElement {
  const button = screen.getByText(label).closest('button')
  if (!button) {
    throw new Error(`No default agent pill labelled ${label}`)
  }
  return button
}

function pressed(label: string): string | null {
  return pill(label).getAttribute('aria-pressed')
}

describe('AgentDefaultSetting', () => {
  it('offers no Chat default where the caller does not', () => {
    renderSetting({ defaultAgent: 'claude' })
    expect(screen.queryByText('Chat')).toBeNull()
  })

  it.each(['claude', 'grok'] as const)(
    'shows Auto instead of an unavailable saved %s default',
    (defaultAgent) => {
      renderSetting({ defaultAgent, availableAgents: ['codex'] })
      expect(pressed('Auto')).toBe('true')
      expect(screen.queryByText(defaultAgent === 'claude' ? 'Claude' : 'Grok')).toBeNull()
      expect(pressed('Codex')).toBe('false')
    }
  )

  it('shows Chat as the one selected default, leaving the stored agent unmarked', () => {
    renderSetting({ defaultAgent: 'claude', chat: { selected: true, onSelect: vi.fn() } })
    expect(pressed('Chat')).toBe('true')
    expect(pressed('Claude')).toBe('false')
    expect(pressed('Auto')).toBe('false')
  })

  it('selects Chat without touching the stored agent', () => {
    const onSelect = vi.fn()
    const onSetDefault = renderSetting({
      defaultAgent: 'claude',
      chat: { selected: false, onSelect }
    })
    fireEvent.click(pill('Chat'))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSetDefault).not.toHaveBeenCalled()
    expect(pressed('Claude')).toBe('true')
  })

  it('picks an agent or Auto while Chat is the default', () => {
    const onSetDefault = renderSetting({
      defaultAgent: null,
      chat: { selected: true, onSelect: vi.fn() }
    })
    fireEvent.click(pill('Codex'))
    expect(onSetDefault).toHaveBeenLastCalledWith('codex')
    fireEvent.click(pill('Auto'))
    expect(onSetDefault).toHaveBeenLastCalledWith(null)
  })
})

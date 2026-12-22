// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { PluginSettingsRow } from './PluginSettingsRow'
import { PluginApprovalContext } from './plugin-approval-context'
import { clickElement, findButton, renderNode, unmountRendered } from './plugin-approval-test-dom'
import { agentRow, viewRow } from './plugin-approval-test-rows'

vi.mock('../ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect
  }: {
    children: React.ReactNode
    onSelect?: () => void
  }) => <button onClick={onSelect}>{children}</button>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

const plugin: PluginHostListEntry = {
  pluginKey: 'zpyoung.quirky-skills',
  consentFingerprint: 'sha256-consent',
  name: 'Quirky Skills',
  version: '1.0.0',
  publisher: 'zpyoung',
  status: 'disabled',
  needsReconsent: false,
  isDev: false,
  official: true,
  bundled: true,
  capabilities: [],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0,
  source: {
    kind: 'bundled',
    reference: 'bundled:zpyoung.quirky-skills',
    resolvedCommit: null,
    contentHash: 'sha256-content'
  }
}

const openApproval = vi.fn()
const approvalContext = {
  rows: [
    { ...agentRow, state: 'changed' as const },
    { ...viewRow, state: 'declined' as const },
    { ...agentRow, pluginKey: 'acme.other', title: 'Someone else' }
  ],
  open: openApproval
}

afterEach(() => {
  unmountRendered()
})

describe('PluginSettingsRow', () => {
  it('shows official provenance', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <PluginSettingsRow
          plugin={plugin}
          busy={false}
          logsOpen={false}
          onReview={vi.fn()}
          onToggleEnabled={vi.fn()}
          onToggleLogs={vi.fn()}
          onRollbackRequest={vi.fn()}
          onRemoveRequest={vi.fn()}
        />
      )
    })

    // Why: official provenance renders as an icon with an accessible label, not badge text.
    expect(container.querySelector('[aria-label="Official"]')).toBeTruthy()
    expect(container.textContent).toContain('Bundled')
    expect(container.textContent).not.toContain('Remove')
    act(() => root.unmount())
  })

  it('shows where each of its agents and views stands, with a way to review them', async () => {
    const container = await renderNode(
      <PluginApprovalContext.Provider value={approvalContext}>
        <PluginSettingsRow
          plugin={{ ...plugin, pluginKey: 'acme.pi-bolt', status: 'idle' }}
          busy={false}
          logsOpen={false}
          onReview={vi.fn()}
          onToggleEnabled={vi.fn()}
          onToggleLogs={vi.fn()}
          onRollbackRequest={vi.fn()}
          onRemoveRequest={vi.fn()}
        />
      </PluginApprovalContext.Provider>
    )

    expect(container.textContent).toContain('Changed')
    expect(container.textContent).toContain('Declined')
    expect(container.textContent).not.toContain('Someone else')
    expect(() => findButton('Review & enable')).toThrow()
    await clickElement(container.querySelector('[data-approval="view:chat"] button')!)
    expect(openApproval).toHaveBeenCalledWith({
      pluginKey: 'acme.pi-bolt',
      subject: { kind: 'view', id: 'chat' }
    })
  })
})

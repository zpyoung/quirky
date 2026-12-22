// @vitest-environment happy-dom

import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { getDefaultSettings } from '../../../../shared/constants'
import { PluginsSettingsSection } from './PluginsSettingsSection'
import { usePluginApprovalRequest, type PluginApprovalTarget } from './plugin-approval-request'
import { clickElement, findButton, renderNode, unmountRendered } from './plugin-approval-test-dom'
import { agentRow, viewRow } from './plugin-approval-test-rows'

vi.mock('./SettingsSection', () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <section>{children}</section>
}))
vi.mock('./ChatPluginSettingsRow', () => ({ ChatPluginSettingsRow: () => null }))
vi.mock('./PluginInstallDialog', () => ({
  PluginInstallDialog: ({ onApplied }: { onApplied: (key: string) => Promise<void> }) => (
    <button onClick={() => void onApplied('acme.pi-bolt')}>Install</button>
  )
}))
vi.mock('./PluginMarketplaceBrowser', () => ({
  PluginMarketplaceBrowser: ({
    renderInstalledContent
  }: {
    renderInstalledContent?: (search: string) => React.ReactNode
  }) => <>{renderInstalledContent?.('')}</>
}))
vi.mock('./PluginConsentDialog', () => ({
  PluginConsentDialog: ({
    plugin,
    onDecision
  }: {
    plugin: PluginHostListEntry | null
    onDecision: (key: string, fingerprint: string, decision: 'approve') => Promise<void>
  }) =>
    plugin ? (
      <button
        onClick={() =>
          void onDecision(plugin.pluginKey, plugin.consentFingerprint ?? '', 'approve')
        }
      >
        Base consent
      </button>
    ) : null
}))

const partsOnly: PluginHostListEntry = {
  pluginKey: 'acme.pi-bolt',
  consentFingerprint: 'parts-only:sha256-consent',
  name: 'Pi-Bolt',
  version: '1.0.0',
  publisher: 'acme',
  status: 'idle',
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  capabilities: [],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0
}

const requestPluginApproval = (request: PluginApprovalTarget) =>
  usePluginApprovalRequest.setState({ request })

const approvals = vi.fn()
const decideApproval = vi.fn()
const list = vi.fn()
const consent = vi.fn()

beforeEach(() => {
  approvals.mockResolvedValue([agentRow, viewRow])
  decideApproval.mockResolvedValue({ kind: 'decided', row: { ...agentRow, state: 'approved' } })
  list.mockResolvedValue([partsOnly])
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      plugins: {
        list,
        refresh: list,
        consent,
        approvals,
        decideApproval,
        onChanged: () => () => {},
        getLogs: vi.fn().mockResolvedValue([])
      }
    }
  })
})

afterEach(() => {
  unmountRendered()
  vi.resetAllMocks()
  usePluginApprovalRequest.setState({ request: null })
  Reflect.deleteProperty(window, 'api')
})

async function renderSection(): Promise<void> {
  const settings = { ...getDefaultSettings('/tmp'), pluginSystemEnabled: true }
  await renderNode(<PluginsSettingsSection mounted settings={settings} updateSettings={vi.fn()} />)
}

const dialogTitle = () =>
  document.body.querySelector('[data-slot="dialog-title"]')?.textContent ?? null

describe('plugin approvals in Settings', () => {
  it('opens the dialog the main process asked for, once', async () => {
    requestPluginApproval({ pluginKey: 'acme.pi-bolt', subject: { kind: 'view', id: 'chat' } })

    await renderSection()

    expect(dialogTitle()).toBe('Let Pi-Bolt draw its own chats?')
    expect(usePluginApprovalRequest.getState().request).toBeNull()
  })

  it('opens a request that arrives while the pane is showing', async () => {
    await renderSection()
    expect(dialogTitle()).toBeNull()

    await act(async () =>
      requestPluginApproval({
        pluginKey: 'acme.pi-bolt',
        subject: { kind: 'agent', id: 'pi-bolt' }
      })
    )

    expect(dialogTitle()).toBe('Allow Pi-Bolt to run an agent?')
  })

  it('holds a new request until the dialog being read is closed', async () => {
    requestPluginApproval({ pluginKey: 'acme.pi-bolt', subject: { kind: 'view', id: 'chat' } })
    await renderSection()

    await act(async () =>
      requestPluginApproval({
        pluginKey: 'acme.pi-bolt',
        subject: { kind: 'agent', id: 'pi-bolt' }
      })
    )
    expect(dialogTitle()).toBe('Let Pi-Bolt draw its own chats?')
    await clickElement(document.body.querySelector('[data-slot="dialog-close"]')!)

    expect(dialogTitle()).toBe('Allow Pi-Bolt to run an agent?')
    expect(decideApproval).not.toHaveBeenCalled()
  })

  it('moves on to the view after the agent is allowed', async () => {
    await renderSection()
    await clickElement(document.body.querySelector('[data-approval="agent:pi-bolt"] button')!)
    approvals.mockResolvedValue([{ ...agentRow, state: 'approved' }, viewRow])

    await clickElement(findButton('Allow agent'))

    expect(dialogTitle()).toBe('Let Pi-Bolt draw its own chats?')
  })

  it('opens approvals, not base consent, after installing a plugin of only agents and views', async () => {
    await renderSection()

    await clickElement(findButton('Install'))

    expect(document.body.textContent).not.toContain('Base consent')
    expect(dialogTitle()).toBe('Allow Pi-Bolt to run an agent?')
  })

  it('asks for base consent first and then the parts of a plugin that needs both', async () => {
    const both: PluginHostListEntry = {
      ...partsOnly,
      consentFingerprint: 'sha256-consent',
      status: 'pending'
    }
    list.mockResolvedValue([both])
    consent.mockResolvedValue([{ ...both, status: 'idle' }])
    await renderSection()

    await clickElement(findButton('Review & enable'))
    await clickElement(findButton('Base consent'))

    expect(dialogTitle()).toBe('Allow Pi-Bolt to run an agent?')
  })
})

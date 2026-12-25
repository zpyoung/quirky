// @vitest-environment happy-dom

import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { getDefaultSettings } from '../../../../shared/constants'
import { PluginsSettingsSection } from './PluginsSettingsSection'
import { usePluginApprovalRequest, type PluginApprovalTarget } from './plugin-approval-request'
import { clickElement, findButton, renderNode, unmountRendered } from './plugin-approval-test-dom'
import { agentRow, extensionRow, viewRow } from './plugin-approval-test-rows'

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

const pendingWorker: PluginHostListEntry = {
  ...partsOnly,
  consentFingerprint: 'updated-worker-access',
  status: 'pending',
  needsReconsent: true,
  hasWorker: true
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
  usePluginApprovalRequest.setState({ request: null, consentPluginKey: null })
  Reflect.deleteProperty(window, 'api')
})

async function renderSection(): Promise<void> {
  const settings = { ...getDefaultSettings('/tmp'), pluginSystemEnabled: true }
  await renderNode(<PluginsSettingsSection mounted settings={settings} updateSettings={vi.fn()} />)
}

const dialogTitle = () =>
  document.body.querySelector('[data-slot="dialog-title"]')?.textContent ?? null

describe('plugin approvals in Settings', () => {
  it('opens changed base permissions requested by Needs you after the plugin list loads', async () => {
    list.mockResolvedValue([pendingWorker])
    consent.mockResolvedValue([{ ...partsOnly, consentFingerprint: 'updated-worker-access' }])
    usePluginApprovalRequest.setState({ consentPluginKey: partsOnly.pluginKey })

    await renderSection()

    expect(findButton('Base consent')).toBeTruthy()
    expect(usePluginApprovalRequest.getState().consentPluginKey).toBeNull()
    expect(consent).not.toHaveBeenCalled()
    await clickElement(findButton('Base consent'))
    expect(consent).toHaveBeenCalledWith({
      pluginKey: partsOnly.pluginKey,
      reviewedFingerprint: 'updated-worker-access',
      decision: 'approve'
    })
  })

  it('opens the first review a plugin tab asked for when the plugin was never approved', async () => {
    list.mockResolvedValue([{ ...pendingWorker, needsReconsent: false }])
    usePluginApprovalRequest.setState({ consentPluginKey: partsOnly.pluginKey })

    await renderSection()

    expect(findButton('Base consent')).toBeTruthy()
    expect(usePluginApprovalRequest.getState().consentPluginKey).toBeNull()
    expect(consent).not.toHaveBeenCalled()
  })

  it('drops a queued consent request if the plugin is already approved', async () => {
    usePluginApprovalRequest.setState({ consentPluginKey: partsOnly.pluginKey })

    await renderSection()

    expect(document.body.textContent).not.toContain('Base consent')
    expect(usePluginApprovalRequest.getState().consentPluginKey).toBeNull()
    expect(consent).not.toHaveBeenCalled()
  })

  it('waits for an agent review to close before showing queued base consent', async () => {
    list.mockResolvedValue([pendingWorker])
    usePluginApprovalRequest.setState({
      request: { pluginKey: partsOnly.pluginKey, subject: { kind: 'agent', id: 'pi-bolt' } },
      consentPluginKey: partsOnly.pluginKey
    })

    await renderSection()

    expect(dialogTitle()).toBe('Allow Pi-Bolt to run an agent?')
    expect(document.body.textContent).not.toContain('Base consent')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(dialogTitle()).toBeNull()
    expect(findButton('Base consent')).toBeTruthy()
  })

  it('queues an agent review that arrives during base consent', async () => {
    list.mockResolvedValue([pendingWorker])
    usePluginApprovalRequest.setState({ consentPluginKey: partsOnly.pluginKey })
    await renderSection()

    await act(async () => {
      requestPluginApproval({
        pluginKey: partsOnly.pluginKey,
        subject: { kind: 'agent', id: 'pi-bolt' }
      })
    })

    expect(findButton('Base consent')).toBeTruthy()
    expect(dialogTitle()).toBeNull()
    expect(usePluginApprovalRequest.getState().request?.subject.kind).toBe('agent')
  })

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

  it('shows modules nobody turned on as off, and asks about them only once their code changed', async () => {
    approvals.mockResolvedValue([{ ...agentRow, state: 'approved' }, extensionRow])
    await renderSection()
    const row = () => document.body.querySelector('[data-approval="extension:pi-bolt"]')
    expect(row()?.textContent).toContain('Off')
    await clickElement(findButton('Install'))
    expect(dialogTitle()).toBeNull()

    approvals.mockResolvedValue([
      { ...agentRow, state: 'approved' },
      { ...extensionRow, state: 'changed' }
    ])
    await clickElement(findButton('Install'))
    expect(dialogTitle()).toBe('Turn on modules inside Pi-Bolt?')
    expect(row()?.textContent).toContain('Changed')
  })

  it('shows modules as off once they are turned off', async () => {
    const turnedOn = { ...extensionRow, state: 'approved' as const }
    approvals.mockResolvedValue([{ ...agentRow, state: 'approved' }, turnedOn])
    await renderSection()
    const row = () => document.body.querySelector('[data-approval="extension:pi-bolt"]')
    expect(row()?.textContent).toContain('Allowed')
    await clickElement(row()!.querySelector('button')!)
    approvals.mockResolvedValue([
      { ...agentRow, state: 'approved' },
      { ...extensionRow, state: 'declined' }
    ])

    await clickElement(findButton('Turn all off'))

    expect(dialogTitle()).toBeNull()
    expect(row()?.textContent).toContain('Off')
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

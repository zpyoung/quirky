// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { getProviderRuntimeContextKey } from '@/lib/provider-runtime-context'
import { JiraIntegrationCard } from './jira-integration-card'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

type StoreState = {
  jiraStatus: {
    connected: boolean
    sites?: { id: string; displayName: string; siteUrl: string; email?: string }[]
  }
  jiraStatusChecked: boolean
  jiraStatusContextKey: string | null
  checkJiraConnection: () => Promise<void>
  disconnectJira: (siteId?: string) => Promise<void>
  testJiraConnection: (siteId: string) => Promise<{ ok: boolean; error?: string }>
  settings: { activeRuntimeEnvironmentId: string | null }
  runtimeEnvironments: { id: string; name: string }[]
  openSettingsPage: () => void
  openSettingsTarget: (target: { pane: string; repoId: string | null }) => void
}

const mocks = vi.hoisted(() => ({
  store: { current: null as StoreState | null },
  status: vi.fn(),
  testConnection: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: StoreState) => unknown) => {
    if (!mocks.store.current) {
      throw new Error('Store state was not installed')
    }
    return selector(mocks.store.current)
  }
}))

vi.mock('@/runtime/runtime-jira-client', () => ({
  jiraStatusForTarget: mocks.status,
  jiraTestConnectionForTarget: mocks.testConnection,
  jiraDisconnect: vi.fn()
}))

vi.mock('@/components/jira-connect-dialog', () => ({
  JiraConnectDialog: ({ onConnected }: { onConnected?: () => void }) => (
    <button type="button" data-testid="simulate-jira-connected" onClick={onConnected}>
      Simulate Jira connected
    </button>
  )
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

function installStore(settings: StoreState['settings']): StoreState {
  const state: StoreState = {
    jiraStatus: {
      connected: true,
      sites: [
        {
          id: 'site-1',
          displayName: 'Acme Jira',
          siteUrl: 'https://acme.atlassian.net',
          email: 'jira@example.test'
        }
      ]
    },
    jiraStatusChecked: true,
    jiraStatusContextKey: getProviderRuntimeContextKey(settings),
    checkJiraConnection: vi.fn(async () => {}),
    disconnectJira: vi.fn(async () => {}),
    testJiraConnection: vi.fn(async () => ({ ok: true })),
    settings,
    runtimeEnvironments: [{ id: 'runtime-1', name: 'Build box' }],
    openSettingsPage: vi.fn(),
    openSettingsTarget: vi.fn()
  }
  mocks.store.current = state
  return state
}

async function renderCard(target?: RuntimeClientTarget): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(<JiraIntegrationCard target={target} />)
  })
  return container
}

describe('JiraIntegrationCard account scope', () => {
  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
    }
    root = null
    container?.remove()
    container = null
    mocks.store.current = null
    await setRendererUiLanguage('en')
  })

  it.each(['en', 'ko'] as const)(
    'renders complete %s connection counts without an English suffix',
    async (language) => {
      await setRendererUiLanguage(language)
      for (const count of [0, 1, 2]) {
        const state = installStore({ activeRuntimeEnvironmentId: null })
        state.jiraStatus.sites = Array.from({ length: count }, (_, index) => ({
          id: `site-${index}`,
          displayName: 'Fixture Jira',
          siteUrl: 'https://fixture.example.test'
        }))
        state.jiraStatus.connected = count > 0
        const rendered = await renderCard()
        const description =
          rendered.querySelector('[data-settings-section="integrations-jira"]')?.textContent ?? ''
        const expected =
          language === 'ko'
            ? `사이트 ${count}개 연결됨`
            : `${count} site${count === 1 ? '' : 's'} connected`
        if (count === 0) {
          expect(description).not.toContain(expected)
          expect(description).not.toContain('0 site')
        } else {
          expect(description).toContain(expected)
        }
        expect(description).not.toMatch(/개(?: 사이트| 워크스페이스)?s/)
        await act(async () => {
          root?.unmount()
        })
        root = null
        container?.remove()
        container = null
      }
    }
  )

  it('shows remote-server account ownership and opens Hosts settings', async () => {
    const state = installStore({ activeRuntimeEnvironmentId: 'runtime-1' })

    const rendered = await renderCard()

    expect(rendered.querySelector('[data-settings-section="integrations-jira"]')).not.toBeNull()
    expect(rendered.textContent).toContain('Account scope: Remote server: Build box')
    expect(rendered.textContent).toContain('Acme Jira')
    expect(rendered.textContent).toContain('https://acme.atlassian.net · jira@example.test')

    await act(async () => {
      Array.from(rendered.querySelectorAll('button'))
        .find((button) => button.textContent === 'Open Remote Servers')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(state.openSettingsPage).toHaveBeenCalledTimes(1)
    expect(state.openSettingsTarget).toHaveBeenCalledWith({
      pane: 'servers',
      repoId: null,
      sectionId: 'default-runtime'
    })
  })

  it('reads and tests the chosen Settings host without borrowing the default host’s sites', async () => {
    const state = installStore({ activeRuntimeEnvironmentId: null })
    const target = { kind: 'environment', environmentId: 'runtime-1' } as const
    mocks.status.mockResolvedValueOnce({
      connected: true,
      viewer: null,
      sites: [{ id: 'remote', displayName: 'Remote Jira', siteUrl: 'https://jira.example.test' }]
    })
    mocks.testConnection.mockResolvedValueOnce({ ok: true })
    const rendered = await renderCard(target)
    expect(rendered.textContent).toContain('Remote Jira')
    expect(rendered.textContent).not.toContain('Acme Jira')
    expect(rendered.textContent).toContain('Host menu at the top of Settings')
    await act(async () => {
      Array.from(rendered.querySelectorAll('button'))
        .find((button) => button.textContent === 'Test')
        ?.click()
    })
    expect(mocks.testConnection).toHaveBeenCalledWith(target, 'remote')
    expect(state.testJiraConnection).not.toHaveBeenCalled()
    expect(rendered.textContent).toContain('Verified')
  })
})

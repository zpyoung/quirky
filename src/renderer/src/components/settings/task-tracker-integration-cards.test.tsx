// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getExecutionHostLabel } from '../../../../shared/execution-host'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { getProviderRuntimeContextKey } from '@/lib/provider-runtime-context'
import { TooltipProvider } from '../ui/tooltip'
import { LinearIntegrationCard } from './task-tracker-integration-cards'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'

const LOCAL_HOST_LABEL = getExecutionHostLabel('local')

type StoreState = {
  linearStatus: {
    connected: boolean
    workspaces?: { id: string; organizationName: string; displayName: string; email?: string }[]
  }
  linearStatusChecked: boolean
  linearStatusContextKey: string | null
  disconnectLinear: () => Promise<void>
  disconnectLinearWorkspace: (workspaceId?: string) => Promise<void>
  checkLinearConnection: (force?: boolean) => Promise<void>
  testLinearConnection: (workspaceId: string) => Promise<{ ok: boolean; error?: string }>
  settings: { activeRuntimeEnvironmentId: string | null }
  runtimeEnvironments: { id: string; name: string }[]
  openSettingsPage: () => void
  openSettingsTarget: (target: { pane: string; repoId: string | null }) => void
}

const mocks = vi.hoisted(() => ({
  store: { current: null as StoreState | null },
  status: vi.fn(),
  disconnect: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: StoreState) => unknown) => {
      if (!mocks.store.current) {
        throw new Error('Store state was not installed')
      }
      return selector(mocks.store.current)
    },
    { getState: () => mocks.store.current }
  )
}))

vi.mock('@/runtime/runtime-linear-client', () => ({
  linearStatusForTarget: mocks.status,
  linearDisconnectWorkspace: mocks.disconnect,
  linearTestConnection: vi.fn()
}))

vi.mock('@/components/linear-api-key-dialog', () => ({
  LinearApiKeyDialog: ({ onConnected }: { onConnected?: () => void }) => (
    <button type="button" data-testid="simulate-linear-connected" onClick={onConnected}>
      Simulate Linear connected
    </button>
  )
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

function installStore(
  connected: boolean,
  settings: StoreState['settings'] = { activeRuntimeEnvironmentId: null }
): StoreState {
  const state: StoreState = {
    linearStatus: {
      connected,
      workspaces: connected
        ? [
            {
              id: 'workspace-1',
              organizationName: 'Acme',
              displayName: 'Acme workspace',
              email: 'linear@example.test'
            }
          ]
        : []
    },
    linearStatusChecked: true,
    linearStatusContextKey: getProviderRuntimeContextKey(settings),
    disconnectLinear: vi.fn(async () => {}),
    disconnectLinearWorkspace: vi.fn(async () => {}),
    checkLinearConnection: vi.fn(async () => {}),
    testLinearConnection: vi.fn(async () => ({ ok: true })),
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
    root?.render(
      <TooltipProvider>
        <LinearIntegrationCard target={target} />
      </TooltipProvider>
    )
  })
  return container
}

describe('LinearIntegrationCard account scope', () => {
  beforeEach(() => {
    // Why: the embedded agent-skill CTA scans installed skills through
    // window.api; without a stub it renders a scan error instead of a state.
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        runtime: localRuntimeApi({
          'skills.discover': () => ({ skills: [], sources: [], scannedAt: 0 })
        })
      }
    })
  })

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
    Reflect.deleteProperty(window, 'api')
  })

  it.each(['en', 'ko'] as const)(
    'renders complete %s connection counts without an English suffix',
    async (language) => {
      await setRendererUiLanguage(language)
      for (const count of [0, 1, 2]) {
        const state = installStore(true)
        state.linearStatus.workspaces = Array.from({ length: count }, (_, index) => ({
          id: `workspace-${index}`,
          organizationName: 'Fixture',
          displayName: 'Fixture workspace'
        }))
        const rendered = await renderCard()
        const description =
          rendered.querySelector('[data-settings-section="integrations-linear"]')?.textContent ?? ''
        const expected =
          language === 'ko'
            ? `워크스페이스 ${count}개 연결됨`
            : `${count} workspace${count === 1 ? '' : 's'} connected`
        expect(description).toContain(expected)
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

  it('shows local-client account ownership when Linear is disconnected', async () => {
    const state = installStore(false)

    const rendered = await renderCard()

    expect(rendered.querySelector('[data-settings-section="integrations-linear"]')).not.toBeNull()
    expect(rendered.textContent).toContain(`Account scope: ${LOCAL_HOST_LABEL}`)
    expect(rendered.textContent).toContain(
      'Credentials and account checks for this provider are owned by this desktop client. To use a server, change Settings > Remote Quirky Servers > New projects open on.'
    )
    expect(rendered.textContent).toContain('Open Remote Servers')
    expect(rendered.textContent).toContain('Add access with a Personal API key')

    await act(async () => {
      Array.from(rendered.querySelectorAll('button'))
        .find((button) => button.textContent === 'Re-check')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(state.checkLinearConnection).toHaveBeenCalledWith(true)
  })

  it('shows remote-server account ownership and connected workspace rows', async () => {
    const state = installStore(true, { activeRuntimeEnvironmentId: 'runtime-1' })

    const rendered = await renderCard()

    expect(rendered.textContent).toContain('Account scope: Remote server: Build box')
    expect(rendered.textContent).toContain(
      'Credentials and account checks for this provider are owned by this remote server. To use another host, change Settings > Remote Quirky Servers > New projects open on.'
    )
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
    expect(rendered.textContent).toContain('Acme')
    expect(rendered.textContent).toContain('Acme workspace · linear@example.test')

    await act(async () => {
      Array.from(rendered.querySelectorAll('button'))
        .find((button) => button.textContent === 'Test')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(state.testLinearConnection).toHaveBeenCalledWith('workspace-1')
  })

  it('disconnects a workspace from the chosen Settings host, not the default host', async () => {
    const state = installStore(true)
    const target = { kind: 'environment', environmentId: 'runtime-1' } as const
    mocks.status
      .mockResolvedValueOnce({
        connected: true,
        viewer: null,
        workspaces: [
          { id: 'remote', organizationName: 'Remote org', displayName: 'Remote workspace' }
        ]
      })
      .mockResolvedValueOnce({ connected: false, viewer: null })
    mocks.disconnect.mockResolvedValueOnce(undefined)
    const rendered = await renderCard(target)
    expect(rendered.textContent).toContain('Remote workspace')
    expect(rendered.textContent).not.toContain('Acme')

    await act(async () => {
      rendered.querySelector<HTMLButtonElement>('[aria-label="Disconnect Remote org"]')?.click()
    })
    expect(mocks.disconnect).toHaveBeenCalledWith(target, 'remote')
    expect(state.disconnectLinearWorkspace).not.toHaveBeenCalled()
    expect(rendered.textContent).toContain('Not connected')
  })

  it('clears verification state after adding another Linear workspace', async () => {
    installStore(true)
    const rendered = await renderCard()

    await act(async () => {
      Array.from(rendered.querySelectorAll('button'))
        .find((button) => button.textContent === 'Test')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(rendered.textContent).toContain('Verified')

    await act(async () => {
      rendered
        .querySelector<HTMLButtonElement>('[data-testid="simulate-linear-connected"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(rendered.textContent).not.toContain('Verified')
  })
})

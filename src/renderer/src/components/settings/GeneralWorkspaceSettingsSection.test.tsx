// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { within } from '@testing-library/react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { invalidateRuntimeHostSettings } from '@/runtime/runtime-client-events'
import { RuntimeClientSettingsController } from '../../../../main/runtime/runtime-client-settings'
import { publishWorkspaceViewChanges } from '../../../../main/runtime/runtime-workspace-view-change-events'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/runtime-environments'
import { getDefaultSettings } from '../../../../shared/constants'
import { GeneralWorkspaceSettingsSection } from './GeneralWorkspaceSettingsSection'
import { SettingsHostScopeProvider } from './settings-host-scope-context'
import type { ReactNode } from 'react'
import type {
  GlobalSettings,
  WorktreeVisibilityDefaults
} from '../../../../shared/global-settings-types'

type VisibilityFixture = {
  loading: boolean
  unavailable: boolean
  defaults: WorktreeVisibilityDefaults | undefined
  sourceDefaultsSupported: boolean
}

const mocks = vi.hoisted(() => {
  const visibility: VisibilityFixture = {
    loading: false,
    unavailable: false,
    defaults: undefined,
    sourceDefaultsSupported: true
  }
  const runtimeEnvironments: PublicKnownRuntimeEnvironment[] = []
  return {
    visibility,
    save: vi.fn(),
    state: {
      runtimeEnvironments,
      runtimeStatusByEnvironmentId: new Map(),
      runtimeEnvironmentCatalogHydrated: true,
      settingsSearchQuery: ''
    }
  }
})

vi.mock('./use-worktree-visibility-defaults', () => ({
  useWorktreeVisibilityDefaults: () => mocks.visibility
}))
vi.mock('@/store', () => {
  const state = { ...mocks.state, saveWorktreeVisibilityDefaults: mocks.save }
  return {
    useAppStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
      getState: () => state
    })
  }
})
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('./WorkspaceDirectorySetting', () => ({ WorkspaceDirectorySetting: () => null }))
vi.mock('./OpenInMenuSetting', () => ({ OpenInMenuSetting: () => null }))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <>{children}</>
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  mocks.save.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  mocks.state.runtimeEnvironments.length = 0
  vi.mocked(callRuntimeRpc).mockReset()
})

function renderSection(
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>,
  options: {
    defaultsSupported?: boolean
    sourceDefaultsSupported?: boolean
    worktreeVisibilityDefaults?: ReturnType<typeof getDefaultSettings>['worktreeVisibilityDefaults']
  } = {}
): void {
  const settings = getDefaultSettings('/home/user')
  mocks.visibility = {
    loading: false,
    unavailable: false,
    defaults:
      options.defaultsSupported === false
        ? undefined
        : (options.worktreeVisibilityDefaults ?? { external: 'hide' }),
    sourceDefaultsSupported: options.sourceDefaultsSupported ?? true
  }
  act(() => {
    root.render(
      <GeneralWorkspaceSettingsSection settings={settings} updateSettings={updateSettings} />
    )
  })
}

function getSegment(label: string, visibility: 'show' | 'hide' = 'show'): HTMLButtonElement {
  const control = container.querySelector<HTMLButtonElement>(
    `[aria-label="Visibility for ${label}"] [data-visibility="${visibility}"]`
  )
  if (!control) {
    throw new Error(`${visibility} segment not found: ${label}`)
  }
  return control
}

describe('GeneralWorkspaceSettingsSection external visibility', () => {
  it('exposes a stable deep-link target for global defaults', () => {
    renderSection(vi.fn())

    expect(
      container.querySelector('[data-settings-section="general-global-worktree-visibility"]')
    ).not.toBeNull()
  })

  it('writes the global Other locations default without touching repositories', async () => {
    renderSection(vi.fn())

    await act(async () => {
      getSegment('Other locations').click()
    })

    expect(mocks.save).toHaveBeenCalledWith({ kind: 'local' }, { external: 'show' })
  })

  it('keeps Other locations available while source defaults require a newer host', () => {
    renderSection(vi.fn(), { defaultsSupported: true, sourceDefaultsSupported: false })

    expect(getSegment('Claude Code').disabled).toBe(true)
    expect(getSegment('GSD').disabled).toBe(true)
    expect(getSegment('Other locations').disabled).toBe(false)
    expect(container.querySelector<HTMLInputElement>('#custom-worktree-root')?.disabled).toBe(true)
    expect(container.textContent).toContain('Update this server to configure source defaults.')
  })

  it('disables all visibility defaults when the paired host lacks base support', () => {
    renderSection(vi.fn(), { defaultsSupported: false, sourceDefaultsSupported: false })

    expect(getSegment('Claude Code').disabled).toBe(true)
    expect(getSegment('GSD').disabled).toBe(true)
    expect(getSegment('Other locations').disabled).toBe(true)
    expect(container.querySelector<HTMLInputElement>('#custom-worktree-root')?.disabled).toBe(true)
    expect(container.textContent).toContain('Update this server to configure visibility defaults.')
  })

  it('writes only Other locations when a downgraded host retains source fields', async () => {
    renderSection(vi.fn(), {
      sourceDefaultsSupported: false,
      worktreeVisibilityDefaults: {
        external: 'hide',
        customSources: [{ id: 'team', rootPath: '/srv/team' }],
        sourcePreferences: { builtIn: { claude: 'show' } }
      }
    })

    await act(async () => {
      getSegment('Other locations').click()
    })

    expect(mocks.save).toHaveBeenCalledWith({ kind: 'local' }, { external: 'show' })
  })

  it('adds a global location disabled by default', async () => {
    renderSection(vi.fn())
    const input = container.querySelector<HTMLInputElement>('#custom-worktree-root')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setValue?.call(input, '/srv/team-worktrees')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    })

    const defaults = mocks.save.mock.calls[0]?.[1]
    expect(defaults).toMatchObject({
      external: 'hide',
      customSources: [{ rootPath: '/srv/team-worktrees' }],
      sourcePreferences: { custom: expect.any(Object) }
    })
    const sourceId = defaults.customSources[0].id
    expect(defaults.sourcePreferences.custom).toEqual({ [sourceId]: 'hide' })
  })
})

it('refreshes Nest Workspaces in the open pane only when its disposable owner changes it', async () => {
  function createOwner(id: string, nestWorkspaces: boolean) {
    const settings = { ...getDefaultSettings('/scratch'), nestWorkspaces }
    const listeners = new Set<(patch: Partial<GlobalSettings>, settings: GlobalSettings) => void>()
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        Object.assign(settings, patch)
        for (const listener of listeners) {
          listener(patch, settings)
        }
        return settings
      },
      onSettingsChanged: (
        listener: (patch: Partial<GlobalSettings>, settings: GlobalSettings) => void
      ) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
    const controller = new RuntimeClientSettingsController(store)
    publishWorkspaceViewChanges(store, (event) => {
      if (event.type === 'hostOwnedSettingsChanged') {
        invalidateRuntimeHostSettings(id)
      }
    })
    mocks.state.runtimeEnvironments.push({
      id,
      name: id,
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      endpoints: [
        { id: 'scratch', kind: 'websocket', label: 'Scratch', endpoint: 'ws://scratch.invalid' }
      ],
      preferredEndpointId: 'scratch'
    })
    return { id, controller }
  }
  const build = createOwner('scratch-build', false)
  const review = createOwner('scratch-review', true)
  const reads: string[] = []
  vi.mocked(callRuntimeRpc).mockImplementation(async (target, method) => {
    if (target.kind !== 'environment' || method !== 'settings.get') {
      throw new Error('Refresh must only read the selected environment')
    }
    const owner = [build, review].find(({ id }) => id === target.environmentId)
    if (!owner) {
      throw new Error('Unknown scratch owner')
    }
    reads.push(owner.id)
    return { settings: owner.controller.get() }
  })
  const localSettings = { ...getDefaultSettings('/scratch/viewer'), nestWorkspaces: true }
  const updateLocal = vi.fn()
  const select = (id: string) => (
    <SettingsHostScopeProvider
      value={{
        scope: { target: { kind: 'environment', environmentId: id }, available: true },
        hostName: id
      }}
    >
      <GeneralWorkspaceSettingsSection
        page="folder"
        settings={localSettings}
        updateSettings={updateLocal}
      />
    </SettingsHostScopeProvider>
  )
  await act(async () => root.render(select(build.id)))
  const toggle = () => within(container).getByRole('switch', { name: 'Nest Workspaces' })
  const openSwitch = toggle()
  expect(openSwitch.getAttribute('aria-checked')).toBe('false')

  await act(async () => {
    await review.controller.update({ nestWorkspaces: false })
  })
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(reads).toEqual([build.id])

  await act(async () => {
    await build.controller.update({ nestWorkspaces: true })
  })
  expect(toggle()).toBe(openSwitch)
  expect(openSwitch.getAttribute('aria-checked')).toBe('true')

  await act(async () => root.render(select(review.id)))
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(reads).toEqual([build.id, build.id, review.id])
  expect(updateLocal).not.toHaveBeenCalled()
})

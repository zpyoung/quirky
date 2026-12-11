// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { GeneralWorkspaceSettingsSection } from './GeneralWorkspaceSettingsSection'
import type { ReactNode } from 'react'
import type {
  GlobalSettings,
  WorktreeVisibilityDefaults
} from '../../../../shared/global-settings-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { projectHostOwnedSettings } from '../../../../shared/host-owned-settings'
import { SettingsHostScopeProvider } from './settings-host-scope-context'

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
  return { visibility, save: vi.fn(), callRuntimeRpc: vi.fn() }
})

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('./use-worktree-visibility-defaults', () => ({
  useWorktreeVisibilityDefaults: () => mocks.visibility
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ saveWorktreeVisibilityDefaults: mocks.save, settingsSearchQuery: '' })
}))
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
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.save.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  mocks.callRuntimeRpc.mockReset()
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function renderSection(
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>,
  options: {
    defaultsSupported?: boolean
    sourceDefaultsSupported?: boolean
    worktreeVisibilityDefaults?: ReturnType<typeof getDefaultSettings>['worktreeVisibilityDefaults']
    target?: RuntimeClientTarget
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
  const target = options.target ?? { kind: 'local' }
  act(() => {
    root.render(
      <SettingsHostScopeProvider value={{ scope: { target, available: true }, hostName: 'Lab' }}>
        <GeneralWorkspaceSettingsSection settings={settings} updateSettings={updateSettings} />
      </SettingsHostScopeProvider>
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

describe('GeneralWorkspaceSettingsSection host-owned nesting', () => {
  const target = { kind: 'environment', environmentId: 'lab-host' } as const
  const selector = 'button[role="switch"][aria-label="Nest Workspaces"]'

  it('reads and changes nesting on the selected host without writing local settings', async () => {
    const localWrite = vi.fn()
    const settings = projectHostOwnedSettings({ nestWorkspaces: false })
    mocks.callRuntimeRpc.mockResolvedValueOnce({ settings }).mockResolvedValueOnce({
      settings: { ...settings, nestWorkspaces: true }
    })
    await act(async () => renderSection(localWrite, { target }))
    const toggle = container.querySelector<HTMLButtonElement>(selector)
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    await act(async () => toggle?.click())
    expect(container.querySelector(selector)?.getAttribute('aria-checked')).toBe('true')
    expect(
      mocks.callRuntimeRpc.mock.calls.map(([host, method, params]) => [host, method, params])
    ).toEqual([
      [target, 'settings.get', undefined],
      [target, 'settings.update', { nestWorkspaces: true }]
    ])
    expect(localWrite).not.toHaveBeenCalled()
  })

  it('offers no nesting write for an older host with an incomplete settings reply', async () => {
    const localWrite = vi.fn()
    mocks.callRuntimeRpc.mockResolvedValueOnce({ settings: { machineName: 'old-lab' } })
    await act(async () => renderSection(localWrite, { target }))
    expect(container.querySelector(selector)).toBeNull()
    expect(mocks.callRuntimeRpc.mock.calls.map(([, method]) => method)).toEqual(['settings.get'])
    expect(localWrite).not.toHaveBeenCalled()
  })
})

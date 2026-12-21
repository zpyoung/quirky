// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { DiscoveredSkill, SkillDiscoveryResult } from '../../../../shared/skills'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '@/runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '@/runtime/runtime-rpc-client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { useAppStore } from '@/store'
import SkillsPage from './SkillsPage'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

function skill(name: string, overrides: Partial<DiscoveredSkill> = {}): DiscoveredSkill {
  return {
    id: `skill-${name}`,
    name,
    description: null,
    providers: ['agent-skills'],
    sourceKind: 'home',
    sourceLabel: 'Agent skills home',
    rootPath: `/home/dev/.agents/skills`,
    directoryPath: `/home/dev/.agents/skills/${name}`,
    skillFilePath: `/home/dev/.agents/skills/${name}/SKILL.md`,
    installed: true,
    updatedAt: null,
    ...overrides
  }
}

function discoveryResult(names: string[]): SkillDiscoveryResult {
  return { skills: names.map((name) => skill(name)), sources: [], scannedAt: 1 }
}

function skillsApi() {
  return {
    deleteSupported: () => Promise.resolve(true)
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function setRuntimeOwner(environmentId: string | null): void {
  useAppStore.setState({
    settings: { activeRuntimeEnvironmentId: environmentId } as GlobalSettings,
    runtimeEnvironments: (environmentId ? [{ id: environmentId }] : []) as never,
    runtimeEnvironmentCatalogSettled: true
  })
}

async function renderPage(): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <SkillsPage />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
  })
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve()
    }
  })
}

/** Skill names currently rendered as rows. */
function renderedSkillNames(): string[] {
  return [...(container?.querySelectorAll('[data-skill-name]') ?? [])].map(
    (node) => node.textContent ?? ''
  )
}

function buttonNamed(name: string): HTMLButtonElement {
  const button = [...(container?.querySelectorAll('button') ?? [])].find(
    (candidate) =>
      candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name
  )
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Missing button: ${name}`)
  }
  return button
}

async function startDeleteSelection(): Promise<void> {
  await act(async () => fireEvent.pointerDown(buttonNamed('More actions'), { button: 0 }))
  const item = [...document.body.querySelectorAll('[role="menuitem"]')].find((candidate) =>
    candidate.textContent?.includes('Delete skills')
  )
  if (!(item instanceof HTMLElement)) {
    throw new Error('Missing Delete skills menu item')
  }
  await act(async () => fireEvent.click(item))
}

function buttonStartingWith(prefix: string): HTMLButtonElement {
  const button = [...(container?.querySelectorAll('button') ?? [])].find((candidate) =>
    candidate.textContent?.trim().startsWith(prefix)
  )
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Missing button starting with: ${prefix}`)
  }
  return button
}

function skillRow(name: string): HTMLElement {
  const row = [...(container?.querySelectorAll('[role="option"]') ?? [])].find(
    (candidate) => candidate.querySelector('[data-skill-name]')?.textContent === name
  )
  if (!(row instanceof HTMLElement)) {
    throw new Error(`Missing skill row: ${name}`)
  }
  return row
}

function selectionCheckbox(name: string): HTMLButtonElement {
  const checkbox = container?.querySelector(`[aria-label="Select ${name}"]`)
  if (!(checkbox instanceof HTMLButtonElement)) {
    throw new Error(`Missing selection checkbox: ${name}`)
  }
  return checkbox
}

beforeEach(() => {
  setRuntimeOwner(null)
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
  clearRuntimeCompatibilityCacheForTests()
  useAppStore.setState({
    settings: null,
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogSettled: false
  })
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('SkillsPage', () => {
  it('uses platform-neutral Escape navigation without stealing editable input Escape', async () => {
    const closeSkillsPage = vi.fn()
    const discover = vi.fn().mockResolvedValue(discoveryResult(['alpha']))
    useAppStore.setState({ closeSkillsPage })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })
    await renderPage()
    await flushMicrotasks()

    const search = container?.querySelector('input[placeholder="Search skills"]')
    if (!(search instanceof HTMLInputElement)) {
      throw new Error('Missing skill search')
    }
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(closeSkillsPage).not.toHaveBeenCalled()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(closeSkillsPage).toHaveBeenCalledOnce()
  })

  it('contains long cross-platform skill paths while preserving the full path', async () => {
    const longPath = `C:\\Users\\quirky\\${'nested-folder\\'.repeat(30)}SKILL.md`
    const discover = vi.fn().mockResolvedValue({
      skills: [skill('long-path', { skillFilePath: longPath })],
      sources: [],
      scannedAt: 1
    } satisfies SkillDiscoveryResult)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    // Why: the path lives in the detail dialog, where it must wrap inside the
    // column instead of pushing the dialog into horizontal scroll.
    await act(async () => fireEvent.click(skillRow('long-path')))

    const dialog = document.querySelector('[role="dialog"]')
    const path = [...(dialog?.querySelectorAll('*') ?? [])].find(
      (element) => element.textContent === longPath && element.children.length === 0
    )
    expect(path?.classList.contains('break-all')).toBe(true)
    expect(path?.textContent).toBe(longPath)
  })

  it('scans the connected remote runtime instead of the client disk', async () => {
    const discover = vi.fn().mockResolvedValue(discoveryResult(['local-only']))
    const call = vi.fn(
      async (args: { method: string; selector?: string }) =>
        createCompatibleRuntimeStatusResponseIfNeeded(args) ??
        (args.method === 'settings.get'
          ? { id: 'settings', ok: true, result: { settings: {} } }
          : { id: 'skills', ok: true, result: discoveryResult(['remote-only']) })
    )
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call }
      }
    })
    setRuntimeOwner('env-1')

    await renderPage()
    await flushMicrotasks()

    expect(discover).not.toHaveBeenCalled()
    expect(renderedSkillNames()).toContain('remote-only')
  })

  // Why: a cold local scan walks every skill root, so it can land after a newer
  // remote scan. Without a generation guard it overwrites the remote list and
  // the page silently shows the client's skills again — #6789 all over.
  it('does not let a slow local scan overwrite a newer remote scan', async () => {
    const localScan = deferred<SkillDiscoveryResult>()
    const discover = vi.fn().mockReturnValue(localScan.promise)
    const call = vi.fn(
      async (args: { method: string; selector?: string }) =>
        createCompatibleRuntimeStatusResponseIfNeeded(args) ??
        (args.method === 'settings.get'
          ? { id: 'settings', ok: true, result: { settings: {} } }
          : { id: 'skills', ok: true, result: discoveryResult(['remote-only']) })
    )
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call }
      }
    })

    await renderPage()
    await act(async () => {
      setRuntimeOwner('env-1')
    })
    await flushMicrotasks()
    expect(renderedSkillNames()).toContain('remote-only')

    localScan.resolve(discoveryResult(['local-only']))
    await flushMicrotasks()

    expect(renderedSkillNames()).toContain('remote-only')
    expect(renderedSkillNames()).not.toContain('local-only')
  })

  it("does not show one runtime's skills when the next runtime scan fails", async () => {
    const discover = vi.fn().mockResolvedValue(discoveryResult(['local-only']))
    const call = vi.fn(async (args: { method: string; selector?: string }) => {
      const compatibilityResponse = createCompatibleRuntimeStatusResponseIfNeeded(args)
      if (compatibilityResponse) {
        return compatibilityResponse
      }
      throw new Error('remote unavailable')
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call }
      }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await renderPage()
    await flushMicrotasks()
    expect(renderedSkillNames()).toEqual(['local-only'])

    await act(async () => {
      setRuntimeOwner('env-1')
    })
    await flushMicrotasks()

    expect(container?.textContent).toContain('Could not scan skills')
    expect(renderedSkillNames()).toEqual([])
  })

  it('keeps scanning rather than listing client skills before the owner is known', async () => {
    const discover = vi.fn().mockResolvedValue(discoveryResult(['local-only']))
    const call = vi.fn()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call }
      }
    })
    useAppStore.setState({ runtimeEnvironmentCatalogSettled: false })

    await renderPage()
    await flushMicrotasks()

    expect(discover).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
    expect(container?.textContent).toContain('Scanning skills')
  })

  it('preserves hidden selections when selecting all filtered results', async () => {
    const discover = vi.fn().mockResolvedValue(discoveryResult(['alpha', 'beta']))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    await startDeleteSelection()
    await act(async () => fireEvent.click(selectionCheckbox('alpha')))

    const search = container?.querySelector('input[placeholder="Search skills"]')
    if (!(search instanceof HTMLInputElement)) {
      throw new Error('Missing skill search')
    }
    await act(async () => fireEvent.input(search, { target: { value: 'beta' } }))
    expect(container?.textContent).toContain('1 selected')

    await act(async () => fireEvent.click(buttonStartingWith('Select all')))
    expect(container?.textContent).toContain('2 selected')
    await act(async () => fireEvent.input(search, { target: { value: '' } }))
    expect(selectionCheckbox('alpha').getAttribute('data-state')).toBe('checked')
    expect(selectionCheckbox('beta').getAttribute('data-state')).toBe('checked')
  })

  it('shows why skills are not deletable and selects only the deletable ones', async () => {
    const discover = vi.fn().mockResolvedValue({
      skills: [
        skill('home-skill'),
        skill('same-name', { id: 'repo:same-name', sourceKind: 'repo' }),
        skill('same-name', { id: 'home:same-name' }),
        skill('bundled-skill', { sourceKind: 'bundled' })
      ],
      sources: [],
      scannedAt: 1
    } satisfies SkillDiscoveryResult)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    await startDeleteSelection()
    expect(container?.textContent).toContain('Not deletable')

    await act(async () => fireEvent.click(buttonStartingWith('Select all')))
    expect(container?.textContent).toContain('3 selected')
  })

  // Why: Escape used to leave the page outright, discarding a selection that can
  // hold dozens of skills chosen one by one.
  it('backs out of delete selection on Escape before leaving the page', async () => {
    const closeSkillsPage = vi.fn()
    const discover = vi.fn().mockResolvedValue(discoveryResult(['alpha']))
    useAppStore.setState({ closeSkillsPage })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    await startDeleteSelection()
    expect(container?.querySelector('[aria-label="Select alpha"]')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(closeSkillsPage).not.toHaveBeenCalled()
    expect(container?.querySelector('[aria-label="Select alpha"]')).toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(closeSkillsPage).toHaveBeenCalledOnce()
  })

  // Why: bundles run to ~30 skills; ticking each box one at a time is the flow
  // this page exists for.
  it('extends the delete selection to a shift-clicked row', async () => {
    const discover = vi.fn().mockResolvedValue(discoveryResult(['alpha', 'beta', 'gamma']))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    await startDeleteSelection()
    await act(async () => fireEvent.click(skillRow('alpha')))
    expect(container?.textContent).toContain('1 selected')

    const gamma = skillRow('gamma')
    await act(async () => {
      fireEvent.pointerDown(gamma, { shiftKey: true })
      fireEvent.click(gamma, { shiftKey: true })
    })
    expect(container?.textContent).toContain('3 selected')
  })

  it('filters by source from the count chips', async () => {
    const discover = vi.fn().mockResolvedValue({
      skills: [skill('home-skill'), skill('plugin-skill', { sourceKind: 'plugin' })],
      sources: [],
      scannedAt: 1
    } satisfies SkillDiscoveryResult)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    await act(async () => fireEvent.click(buttonStartingWith('Plugin')))

    expect(renderedSkillNames()).toEqual(['plugin-skill'])
    expect(container?.textContent).toContain('1 result')
  })

  it('drops stale selections when a refreshed scan no longer contains the skill', async () => {
    const discover = vi
      .fn()
      .mockResolvedValueOnce(discoveryResult(['alpha', 'beta']))
      .mockResolvedValueOnce(discoveryResult(['beta']))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })

    await renderPage()
    await flushMicrotasks()
    await startDeleteSelection()
    await act(async () => fireEvent.click(selectionCheckbox('alpha')))
    expect(container?.textContent).toContain('1 selected')

    await act(async () => fireEvent.click(buttonNamed('Refresh')))
    await flushMicrotasks()
    expect(container?.textContent).toContain('0 selected')
    expect(renderedSkillNames()).toEqual(['beta'])
  })
  it('distinguishes a failed scan from empty skill folders', async () => {
    const discover = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "Error invoking remote method 'skills:discover': Error: EACCES: permission denied\nSSH host unavailable"
        )
      )
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await renderPage()
    await flushMicrotasks()

    expect(container?.textContent).toContain('Could not scan skills')
    expect(container?.textContent).toContain('EACCES: permission denied')
    expect(container?.textContent).toContain('SSH host unavailable')
    expect(container?.textContent).not.toContain('Error invoking remote method')
    // Why: nothing was scanned, so "the scanned skill folders are empty" would be a claim we cannot make.
    expect(container?.textContent).not.toContain('No skills found')
  })

  it('retries the failed scan from the error band and clears it on success', async () => {
    const discover = vi
      .fn()
      .mockRejectedValueOnce(new Error('EACCES: permission denied'))
      .mockResolvedValueOnce(discoveryResult(['alpha']))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await renderPage()
    await flushMicrotasks()
    await act(async () => fireEvent.click(buttonNamed('Retry')))
    await flushMicrotasks()

    expect(container?.textContent).not.toContain('Could not scan skills')
    expect(renderedSkillNames()).toEqual(['alpha'])
  })

  it('keeps a previously confirmed empty result visible when a refresh fails', async () => {
    const discover = vi
      .fn()
      .mockResolvedValueOnce(discoveryResult([]))
      .mockRejectedValueOnce(new Error('host unavailable'))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await renderPage()
    await flushMicrotasks()
    expect(container?.textContent).toContain('No skills found')

    await act(async () => fireEvent.click(buttonNamed('Refresh')))
    await flushMicrotasks()

    expect(container?.textContent).toContain('Could not scan skills')
    expect(container?.textContent).toContain('No skills found')
  })
})

describe('SkillsPage sharing switch', () => {
  const PDF_PATH = '/home/dev/.claude/skills/pdf/SKILL.md'
  const originalUpdateSettings = useAppStore.getState().updateSettings

  function sharingSkills(): SkillDiscoveryResult {
    return {
      skills: [
        skill('release', { providers: ['agent-skills'] }),
        skill('pdf', {
          providers: ['claude', 'agent-skills'],
          skillFilePath: PDF_PATH,
          directoryPath: '/home/dev/.claude/skills/pdf'
        })
      ],
      sources: [],
      scannedAt: 1
    }
  }

  function setUnshared(paths: string[]): void {
    setRuntimeOwner(null)
    const current = useAppStore.getState().settings
    if (current) {
      useAppStore.setState({ settings: { ...current, nativeChatUnsharedSkills: paths } })
    }
  }

  function shareSwitch(name: string): HTMLElement {
    const found = skillRow(name).querySelector('[role="switch"]')
    if (!(found instanceof HTMLElement)) {
      throw new Error(`Missing share switch: ${name}`)
    }
    return found
  }

  async function renderLocal(unshared: string[] = []): Promise<void> {
    const discover = vi.fn().mockResolvedValue(sharingSkills())
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        skills: skillsApi(),
        runtime: localRuntimeApi({ 'skills.discover': discover }),
        runtimeEnvironments: { call: vi.fn() }
      }
    })
    setUnshared(unshared)
    await renderPage()
    await flushMicrotasks()
  }

  afterEach(() => {
    useAppStore.setState({ updateSettings: originalUpdateSettings })
  })

  it('offers "Share with other engines" on every skill, on by default', async () => {
    await renderLocal()

    for (const name of ['release', 'pdf']) {
      expect(shareSwitch(name).getAttribute('aria-checked')).toBe('true')
      expect(skillRow(name).textContent).toContain('Share with other engines')
    }
    expect(container?.querySelector('[data-skill-share-hint]')?.textContent).toBe(
      'Applies to native chats on their next start.'
    )
    expect(container?.querySelector('[data-skill-share-off-hint]')).toBeNull()
  })

  it('shows an unshared skill off, naming the engines that keep loading it', async () => {
    await renderLocal([PDF_PATH])

    expect(shareSwitch('pdf').getAttribute('aria-checked')).toBe('false')
    expect(shareSwitch('release').getAttribute('aria-checked')).toBe('true')
    expect(container?.querySelector('[data-skill-share-off-hint]')?.textContent).toBe(
      'Still loads in Claude chats and engines that read this folder. Other engines stop getting it on their next start.'
    )
  })

  it('writes the skill file to this computer’s settings when the switch goes off, and removes it when on', async () => {
    const updateSettings = vi.fn(async (updates: Partial<GlobalSettings>) => {
      setUnshared(updates.nativeChatUnsharedSkills ?? [])
    })
    useAppStore.setState({ updateSettings })
    await renderLocal()

    await act(async () => fireEvent.click(shareSwitch('pdf')))
    expect(updateSettings).toHaveBeenLastCalledWith({ nativeChatUnsharedSkills: [PDF_PATH] })
    expect(shareSwitch('pdf').getAttribute('aria-checked')).toBe('false')

    await act(async () => fireEvent.click(shareSwitch('pdf')))
    expect(updateSettings).toHaveBeenLastCalledWith({ nativeChatUnsharedSkills: [] })
  })

  it('keeps the row closed when the switch is clicked', async () => {
    useAppStore.setState({ updateSettings: vi.fn() })
    await renderLocal()

    await act(async () => fireEvent.click(shareSwitch('release')))

    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('reads and writes a connected runtime’s own switches', async () => {
    const calls: { method: string; params?: Record<string, unknown> }[] = []
    const call = vi.fn(async (args: { method: string; params?: Record<string, unknown> }) => {
      calls.push(args)
      if (args.method === 'settings.get') {
        return {
          id: 'get',
          ok: true,
          result: { settings: { nativeChatUnsharedSkills: [PDF_PATH] } }
        }
      }
      if (args.method === 'settings.update') {
        return { id: 'put', ok: true, result: { settings: args.params ?? {} } }
      }
      return (
        createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
          id: 'skills',
          ok: true,
          result: sharingSkills()
        }
      )
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { skills: skillsApi(), runtimeEnvironments: { call } }
    })
    setRuntimeOwner('env-1')

    await renderPage()
    await flushMicrotasks()
    expect(shareSwitch('pdf').getAttribute('aria-checked')).toBe('false')

    await act(async () => fireEvent.click(shareSwitch('release')))
    await flushMicrotasks()

    expect(calls.find((entry) => entry.method === 'settings.update')?.params).toEqual({
      nativeChatUnsharedSkills: [PDF_PATH, '/home/dev/.agents/skills/release/SKILL.md']
    })
  })

  it('applies two quick switch changes in turn, so neither replaces the other', async () => {
    const updates: string[][] = []
    let releaseFirst: () => void = () => {}
    const firstSettled = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const call = vi.fn(async (args: { method: string; params?: Record<string, unknown> }) => {
      if (args.method === 'settings.get') {
        return {
          id: 'get',
          ok: true,
          result: { settings: { nativeChatUnsharedSkills: [PDF_PATH] } }
        }
      }
      if (args.method === 'settings.update') {
        const list = args.params?.nativeChatUnsharedSkills
        updates.push(Array.isArray(list) ? list : [])
        if (updates.length === 1) {
          await firstSettled
        }
        return { id: 'put', ok: true, result: { settings: args.params ?? {} } }
      }
      return (
        createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
          id: 'skills',
          ok: true,
          result: sharingSkills()
        }
      )
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { skills: skillsApi(), runtimeEnvironments: { call } }
    })
    setRuntimeOwner('env-1')
    await renderPage()
    await flushMicrotasks()

    await act(async () => fireEvent.click(shareSwitch('release')))
    await act(async () => fireEvent.click(shareSwitch('pdf')))
    expect(updates).toHaveLength(1)
    await act(async () => releaseFirst())
    await flushMicrotasks()

    expect(updates).toEqual([
      [PDF_PATH, '/home/dev/.agents/skills/release/SKILL.md'],
      ['/home/dev/.agents/skills/release/SKILL.md']
    ])
  })

  it('shows no switch while a connected runtime’s list is unknown', async () => {
    const call = vi.fn(async (args: { method: string }) => {
      if (args.method === 'settings.get') {
        throw new Error('unreachable')
      }
      return (
        createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
          id: 'skills',
          ok: true,
          result: sharingSkills()
        }
      )
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { skills: skillsApi(), runtimeEnvironments: { call } }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setRuntimeOwner('env-1')

    await renderPage()
    await flushMicrotasks()

    expect(renderedSkillNames()).toEqual(['release', 'pdf'])
    expect(container?.querySelector('[role="switch"]')).toBeNull()
  })
})

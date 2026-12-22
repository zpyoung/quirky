// @vitest-environment happy-dom

import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LINEAR_AGENT_SKILL_NAMES } from '@/lib/agent-feature-install-commands'
import {
  LinearAgentSkillSetupPrompt,
  _linearAgentSkillSetupPromptInternalsForTests
} from './LinearAgentSkillSetupPrompt'

const HOST_DISMISS_STORAGE_KEY = 'quirky.linearTicketsSkill.setupDismissed.host'

const mocks = vi.hoisted(() => ({
  skillState: {
    installed: false,
    loading: false,
    error: null as string | null,
    skills: [],
    refresh: vi.fn(async () => {})
  },
  useInstalledAgentSkillNames: vi.fn(),
  getCliStatus: vi.fn(),
  panelProps: [] as Record<string, unknown>[]
}))

vi.mock('@/hooks/useInstalledAgentSkills', async (importOriginal) => ({
  ...(await importOriginal()),
  useInstalledAgentSkillNames: mocks.useInstalledAgentSkillNames
}))

vi.mock('../settings/AgentSkillSetupPanel', () => ({
  AgentSkillSetupPanel: (props: Record<string, unknown> & { children?: ReactNode }) => {
    mocks.panelProps.push(props)
    return (
      <section data-testid="linear-skill-inline-panel">
        <h2>{String(props.title)}</h2>
        <p>{String(props.description)}</p>
        <code>{String(props.command)}</code>
        <button
          type="button"
          onClick={() => {
            if (typeof props.onBeforeOpenTerminal === 'function') {
              void props.onBeforeOpenTerminal()
            }
          }}
        >
          Mock install
        </button>
        <button
          type="button"
          disabled={Boolean(props.loading)}
          data-loading={String(Boolean(props.loading))}
          onClick={() => void (props.onRecheck as () => void | Promise<void>)()}
        >
          Re-check
        </button>
      </section>
    )
  }
}))

function modalPromptProps(): ComponentProps<typeof LinearAgentSkillSetupPrompt> {
  return { linked: true, remote: false, surface: 'modal' }
}

function expectNoCliStatusQuery(): void {
  expect(mocks.getCliStatus).not.toHaveBeenCalled()
}

let root: Root | null = null
let container: HTMLDivElement | null = null

function installLocalStorageShim(): void {
  const values = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value)
    }
  })
}

async function renderPrompt(
  props: ComponentProps<typeof LinearAgentSkillSetupPrompt>
): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(<LinearAgentSkillSetupPrompt {...props} />)
  })
  if (props.surface === 'modal') {
    await import('./LinearAgentSkillSetupDialog')
  }
  await act(async () => {})
  return container
}

async function updatePrompt(
  props: ComponentProps<typeof LinearAgentSkillSetupPrompt>
): Promise<void> {
  await act(async () => {
    root?.render(<LinearAgentSkillSetupPrompt {...props} />)
  })
  await act(async () => {})
}

async function unmountPrompt(): Promise<void> {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
  }
  root = null
  container?.remove()
  container = null
}

function findBodyButton(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find(
    (button) => button.textContent === label
  )
}

async function settleRender(): Promise<void> {
  await import('./LinearAgentSkillSetupDialog')
  await act(async () => {})
  await act(async () => {})
}

async function showSuccessfulModalRecheck(): Promise<void> {
  await renderPrompt({ linked: true, remote: false, surface: 'modal' })

  mocks.skillState.refresh.mockImplementationOnce(async () => {
    mocks.skillState.installed = true
  })

  await act(async () => {
    findBodyButton('Re-check')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await settleRender()
}

describe('LinearAgentSkillSetupPrompt', () => {
  beforeEach(() => {
    Object.assign(mocks.skillState, { installed: false, loading: false, error: null, skills: [] })
    mocks.skillState.refresh.mockReset().mockImplementation(async () => {})
    mocks.useInstalledAgentSkillNames.mockReset()
    mocks.useInstalledAgentSkillNames.mockReturnValue(mocks.skillState)
    mocks.getCliStatus.mockReset()
    mocks.panelProps.length = 0
    installLocalStorageShim()
    window.localStorage.clear()
    _linearAgentSkillSetupPromptInternalsForTests.resetSessionReminders()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        cli: {
          getInstallStatus: mocks.getCliStatus
        }
      }
    })
  })

  afterEach(async () => {
    await unmountPrompt()
    window.localStorage.clear()
    _linearAgentSkillSetupPromptInternalsForTests.resetSessionReminders()
    Reflect.deleteProperty(window, 'api')
  })

  it('shows a compact host setup prompt about only the skill when it is missing', async () => {
    const rendered = await renderPrompt({ linked: true, remote: false })

    expect(rendered.textContent).toContain('Set up Linear agent skill')
    expect(rendered.textContent).toContain('Linear agent skill is missing.')
    expect(rendered.textContent).not.toContain('Quirky CLI')
    expect(rendered.textContent).toContain('Install it for host agent handoffs')
    expectNoCliStatusQuery()
    expect(mocks.useInstalledAgentSkillNames).toHaveBeenCalledWith(
      LINEAR_AGENT_SKILL_NAMES,
      expect.objectContaining({ enabled: true, sourceKinds: ['home'] })
    )
  })

  it('hides when the prompt is not linked or both prerequisites are ready', async () => {
    mocks.skillState.installed = true

    const unlinked = await renderPrompt({ linked: false, remote: false })
    expect(unlinked.textContent).not.toContain('Set up Linear agent skill')

    await unmountPrompt()

    const ready = await renderPrompt({ linked: true, remote: false })
    expect(ready.textContent).not.toContain('Set up Linear agent skill')
  })

  it('treats installed skills as ready without registration', async () => {
    mocks.skillState.installed = true

    const inline = await renderPrompt({ linked: true, remote: false })
    expect(inline.textContent).not.toContain('Set up Linear agent skill')

    await unmountPrompt()

    await renderPrompt({ linked: true, remote: false, surface: 'modal' })
    expect(document.body.textContent).not.toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
    expectNoCliStatusQuery()
  })

  it('persists host dismissal forever for the host setup target', async () => {
    const rendered = await renderPrompt({ linked: true, remote: false })

    await act(async () => {
      rendered
        .querySelector<HTMLButtonElement>('button[aria-label="Dismiss Linear agent skill setup"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBe('1')
    expect(rendered.textContent).not.toContain('Set up Linear agent skill')
  })

  it('persists remote dismissal and uses remote-safe copy', async () => {
    const rendered = await renderPrompt({
      linked: true,
      remote: true,
      settings: {
        activeRuntimeEnvironmentId: 'runtime-1'
      }
    })

    expect(rendered.textContent).toContain('remote agent environments may need separate setup')
    expectNoCliStatusQuery()
    expect(mocks.useInstalledAgentSkillNames).toHaveBeenCalledWith(
      LINEAR_AGENT_SKILL_NAMES,
      expect.objectContaining({
        enabled: true,
        sourceKinds: ['home']
      })
    )

    await act(async () => {
      rendered
        .querySelector<HTMLButtonElement>('button[aria-label="Dismiss Linear agent skill setup"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBe('1')
    expect(rendered.textContent).not.toContain('Set up Linear agent skill')
  })

  it('keeps the prompt usable and loads the lazy setup dialog only when requested', async () => {
    const rendered = await renderPrompt({ linked: true, remote: false })

    expect(document.body.querySelector('[data-testid="linear-skill-inline-panel"]')).toBeNull()

    const setupButton = Array.from(rendered.querySelectorAll('button')).find(
      (button) => button.textContent === 'Set up'
    )
    await act(async () => {
      setupButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await settleRender()

    expect(document.body.querySelector('[data-testid="linear-skill-inline-panel"]')).not.toBeNull()
    expect(document.body.textContent).toContain('quirky-linear')

    const installButton = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent === 'Mock install'
    )
    await act(async () => {
      installButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(mocks.panelProps.at(-1)?.preInstallNotice).toBeUndefined()
    expect(mocks.panelProps.at(-1)?.getPrerequisiteStatus).toBeUndefined()
    expectNoCliStatusQuery()
  })

  it('auto-opens as a modal-only prompt and treats the × close as a casual snooze', async () => {
    await renderPrompt({ linked: true, remote: false, surface: 'modal' })

    expect(container?.textContent).not.toContain('Set up Linear agent skill')
    expect(document.body.textContent).toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
    expect(document.body.textContent).toContain('Linear agent skill is missing.')
    expect(document.body.textContent).toContain('Mock install')
    // Why: the permanent opt-out is an EyeOff icon (no visible text); the casual
    // dismiss is the dialog ×. Neither "Not now" nor any dismiss label shows as text.
    expect(document.body.textContent).not.toContain('Not now')
    expect(mocks.panelProps.at(-1)?.preInstallNotice).toBeUndefined()

    // Why: the × must snooze for the session, not persist a permanent dismissal.
    const closeButton = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent === 'Close'
    )
    await act(async () => {
      closeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBeNull()
    expect(document.body.textContent).not.toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
  })

  it('keeps the modal open with success copy after a modal Re-check succeeds', async () => {
    await showSuccessfulModalRecheck()

    expect(document.body.textContent).toContain('Linear ticket access is ready')
    expect(document.body.textContent).toContain(
      'Agents can now read and update linked Linear tickets from this workspace.'
    )
    expect(document.body.textContent).toContain('Linear ticket access ready')
    expect(document.body.textContent).not.toContain('Mock install')
    expect(document.body.textContent).not.toContain("Don't show again")
    expect(document.body.textContent).not.toContain('Not now')
  })

  it('closes success with Done without permanent dismissal or session snooze', async () => {
    await showSuccessfulModalRecheck()

    await act(async () => {
      findBodyButton('Done')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBeNull()
    expect(document.body.textContent).not.toContain('Linear ticket access is ready')

    await act(async () => {
      root?.unmount()
    })
    root = null
    container?.remove()
    container = null

    mocks.skillState.installed = false

    await renderPrompt({ linked: true, remote: false, surface: 'modal' })
    expect(document.body.textContent).toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
  })

  it('closes success with the dialog close button without permanent dismissal or session snooze', async () => {
    await showSuccessfulModalRecheck()

    await act(async () => {
      findBodyButton('Close')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBeNull()
    expect(document.body.textContent).not.toContain('Linear ticket access is ready')

    await act(async () => {
      root?.unmount()
    })
    root = null
    container?.remove()
    container = null

    mocks.skillState.installed = false

    await renderPrompt({ linked: true, remote: false, surface: 'modal' })
    expect(document.body.textContent).toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
  })

  it('closes success with Escape without permanent dismissal or session snooze', async () => {
    await showSuccessfulModalRecheck()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await settleRender()

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBeNull()
    expect(document.body.textContent).not.toContain('Linear ticket access is ready')
  })

  it('closes success with outside click without permanent dismissal or session snooze', async () => {
    await showSuccessfulModalRecheck()

    const overlay = document.body.querySelector('[data-slot="dialog-overlay"]')
    await act(async () => {
      overlay?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      overlay?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      overlay?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await settleRender()

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBeNull()
    expect(document.body.textContent).not.toContain('Linear ticket access is ready')
  })

  it('still removes the inline prompt after an inline Re-check succeeds', async () => {
    const rendered = await renderPrompt({ linked: true, remote: false })

    mocks.skillState.refresh.mockImplementationOnce(async () => {
      mocks.skillState.installed = true
    })

    const recheckButton = Array.from(rendered.querySelectorAll('button')).find(
      (button) => button.textContent === 'Re-check'
    )
    await act(async () => {
      recheckButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    // Why: the real skill hook re-renders on refresh; this mock only mutates a shared object.
    await updatePrompt({ linked: true, remote: false })

    expect(mocks.skillState.refresh).toHaveBeenCalled()
    expect(rendered.textContent).not.toContain('Set up Linear agent skill')
    expectNoCliStatusQuery()
  })

  it('keeps the missing setup modal visible after a partial Re-check', async () => {
    await renderPrompt(modalPromptProps())

    await act(async () => {
      findBodyButton('Re-check')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await settleRender()

    expect(document.body.textContent).toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
    expect(document.body.textContent).toContain('Linear agent skill is missing.')
    expect(document.body.textContent).not.toContain('Linear ticket access is ready')
  })

  it('keeps the modal mounted and the Re-check action loading during a slow modal check', async () => {
    const props = modalPromptProps()
    await renderPrompt(props)
    let resolveSkillRefresh: () => void = () => {}
    mocks.skillState.refresh.mockImplementation(() => {
      mocks.skillState.loading = true
      return new Promise<void>((resolve) => {
        resolveSkillRefresh = resolve
      })
    })

    await act(async () => {
      findBodyButton('Re-check')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await updatePrompt(props)
    expect(document.body.textContent).toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
    expect(mocks.panelProps.at(-1)).toEqual(expect.objectContaining({ loading: true }))

    mocks.skillState.installed = true
    mocks.skillState.loading = false
    resolveSkillRefresh()
    await updatePrompt(props)
    expect(document.body.textContent).toContain('Linear ticket access is ready')
  })

  it('follows the skill hook loading state while the previous refresh is pending', async () => {
    await renderPrompt(modalPromptProps())
    let finishRefresh: () => void = () => {}
    mocks.skillState.refresh.mockImplementation(() => {
      mocks.skillState.loading = true
      return new Promise<void>((resolve) => {
        finishRefresh = resolve
      })
    })
    await act(async () => {
      findBodyButton('Re-check')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(mocks.panelProps.at(-1)).toEqual(expect.objectContaining({ loading: true }))

    // The skill hook owns loading, independently of the old request.
    mocks.skillState.loading = false
    await updatePrompt(modalPromptProps())
    expect(mocks.panelProps.at(-1)).toEqual(expect.objectContaining({ loading: false }))
    finishRefresh()
    await settleRender()
    expect(document.body.textContent).not.toContain('Linear ticket access is ready')
  })

  it('uses remote-safe success copy for remote workspaces', async () => {
    await renderPrompt({ linked: true, remote: true, surface: 'modal' })

    mocks.skillState.refresh.mockImplementationOnce(async () => {
      mocks.skillState.installed = true
    })

    await act(async () => {
      findBodyButton('Re-check')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await settleRender()

    expect(document.body.textContent).toContain(
      'Host agents can now use linked Linear tickets. Remote agent environments may still need their own setup.'
    )
  })

  it('permanently dismisses the modal-only prompt when requested', async () => {
    await renderPrompt({ linked: true, remote: false, surface: 'modal' })

    // Why: permanent dismiss is now an EyeOff icon button (aria-label, no text).
    const dismissButton = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Don\'t show again"]'
    )
    await act(async () => {
      dismissButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(window.localStorage.getItem(HOST_DISMISS_STORAGE_KEY)).toBe('1')
    expect(document.body.textContent).not.toContain(
      'Enable agents to read and edit the attached Linear ticket.'
    )
  })
})

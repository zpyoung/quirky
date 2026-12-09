// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOrchestrationUsageExamples } from '@/lib/orchestration-usage-examples'
import { getDefaultSettings } from '../../../../shared/constants'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { useAppStore } from '../../store'
import { OrchestrationPane } from './OrchestrationPane'
import { getOrchestrationPaneSearchEntries } from './orchestration-search'
import { matchesSettingsSearch } from './settings-search'
import { SKILLS_CLI_VERSION } from '../../../../shared/agent-feature-install-commands'
import { QUIRKY_SKILLS_REPOSITORY_URL } from '../../../../shared/fork-skills-repository/skills-repository-url'
import { LOCAL_SETTINGS_HOST_SCOPE, type SettingsHostScope } from './settings-host-scope'

const INSTALL_COMMAND = `npx skills@${SKILLS_CLI_VERSION} add ${QUIRKY_SKILLS_REPOSITORY_URL}/tree/${QUIRKY_BUILD_COMMIT} --skill quirky-orchestration --global`
const WINDOWS_INSTALL_COMMAND = `cmd.exe /d /s /c "where.exe npx >nul 2>nul & if errorlevel 1 (echo ERROR: npx was not found. Install Node.js LTS from https://nodejs.org/ to get npx. & echo Then close this terminal and start skill setup again - a new terminal picks up the updated PATH. & exit /b 1) else (npx skills@${SKILLS_CLI_VERSION} add ${QUIRKY_SKILLS_REPOSITORY_URL}/tree/${QUIRKY_BUILD_COMMIT} --skill quirky-orchestration --global)"`

const mocks = vi.hoisted(() => ({
  dialogProps: [] as Record<string, unknown>[],
  panelProps: [] as Record<string, unknown>[],
  skillInstalled: true,
  updateSettings: vi.fn()
}))

vi.mock('./AgentSkillSetupPanel', () => ({
  AgentSkillSetupPanel: (
    props: Record<string, unknown> & { actionHint?: ReactNode; footer?: ReactNode }
  ) => {
    mocks.panelProps.push(props)
    return (
      <section>
        <h3>{String(props.title)}</h3>
        <span>{props.installed ? 'Installed' : 'Not installed'}</span>
        <code>{String(props.command)}</code>
        <code>{String(props.installedCommand)}</code>
        <button type="button">{props.installed ? 'Update' : 'Install'}</button>
        <button type="button">Re-check</button>
        {props.actionHint}
        {props.footer}
      </section>
    )
  }
}))

vi.mock('./OrchestrationSkillPromptDialog', () => ({
  OrchestrationSkillPromptDialog: (props: Record<string, unknown>) => {
    mocks.dialogProps.push(props)
    return props.open ? (
      <div data-testid="orchestration-skill-prompt-dialog">
        <code>{String(props.command)}</code>
      </div>
    ) : null
  }
}))

vi.mock('@/hooks/useInstalledAgentSkills', () => ({
  GLOBAL_AGENT_SKILL_SOURCE_KINDS: ['home'],
  useInstalledAgentSkill: () => ({
    installed: mocks.skillInstalled,
    loading: false,
    error: null,
    skills: [
      {
        id: 'claude',
        name: 'quirky-orchestration',
        description: null,
        providers: ['claude'],
        sourceKind: 'home',
        sourceLabel: 'Claude Code home',
        rootPath: '/Users/test/.claude/skills',
        directoryPath: '/Users/test/.claude/skills/quirky-orchestration',
        skillFilePath: '/Users/test/.claude/skills/quirky-orchestration/SKILL.md',
        installed: true,
        updatedAt: null
      }
    ],
    sources: [
      {
        id: 'home-claude',
        label: 'Claude Code home',
        path: '/Users/test/.claude/skills',
        sourceKind: 'home',
        providers: ['claude'],
        owner: 'claude',
        exists: true
      }
    ],
    refresh: vi.fn()
  })
}))

vi.mock('@/hooks/useDetectedAgents', () => ({
  useDetectedAgents: () => ({
    detectedIds: ['claude', 'codex', 'gemini'],
    isLoading: false,
    isRefreshing: false,
    refresh: vi.fn()
  })
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function setNativeValue(input: HTMLInputElement, text: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setValue?.call(input, text)
}

function getPaneProps(
  settings: GlobalSettings = getDefaultSettings('/tmp'),
  hostScope: SettingsHostScope = LOCAL_SETTINGS_HOST_SCOPE
) {
  return { settings, hostScope, updateSettings: mocks.updateSettings }
}

async function renderPane(
  settings: GlobalSettings = getDefaultSettings('/tmp'),
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(<OrchestrationPane {...getPaneProps(settings, hostScope)} />)
  })
  return container
}

describe('OrchestrationPane', () => {
  beforeEach(() => {
    useAppStore.setState({ settingsSearchQuery: '' })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...window.api,
        platform: {
          get: () => ({ platform: 'win32', osRelease: 'test' })
        },
        wsl: {
          isAvailable: vi.fn().mockResolvedValue(false),
          listDistros: vi.fn().mockResolvedValue([])
        },
        pwsh: {
          isAvailable: vi.fn().mockResolvedValue(false)
        },
        gitBash: {
          isAvailable: vi.fn().mockResolvedValue(false)
        },
        runtime: {
          getStatus: vi.fn().mockResolvedValue({ hostPlatform: 'win32' })
        }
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
    mocks.dialogProps.length = 0
    mocks.panelProps.length = 0
    mocks.skillInstalled = true
    mocks.updateSettings.mockReset()
    delete (globalThis as { __QUIRKY_WEB_CLIENT__?: boolean }).__QUIRKY_WEB_CLIENT__
  })

  it('keeps skill setup visible after install and shows agent coverage plus examples', () => {
    const markup = renderToStaticMarkup(<OrchestrationPane {...getPaneProps()} />)

    expect(markup).toContain('Orchestration skill')
    expect(markup).toContain('Installed')
    expect(markup).toContain('Agent coverage')
    expect(markup).not.toContain('Prefer your own terminal?')
    expect(markup).not.toContain('Copy update command')
    expect(markup).toContain('detected agents')
    expect(markup).toContain('Gemini')
    expect(markup).toContain('Ready')
    expect(markup).toContain('How to use it')
    expect(markup).not.toContain('See examples')
    const examples = getOrchestrationUsageExamples()
    expect(examples).toHaveLength(5)
    for (const example of examples) {
      expect(markup).toContain(example.title)
    }
    expect(markup).toMatch(/<button\b[^>]*>[\s\S]*?Update[\s\S]*?<\/button>/)
    expect(markup).toContain('Re-check')
  })

  it('renders nested worker depth as an unbounded positive whole-number input', () => {
    const markup = renderToStaticMarkup(<OrchestrationPane {...getPaneProps()} />)

    expect(markup).toContain('Nested worker depth')
    expect(markup).toContain('type="number"')
    expect(markup).toContain('aria-label="Nested worker depth"')
    const container = document.createElement('div')
    container.innerHTML = markup
    const depth = container.querySelector('input[aria-label="Nested worker depth"]')
    expect(depth?.getAttribute('min')).toBe('1')
    expect(depth?.hasAttribute('max')).toBe(false)
    expect(markup).not.toContain('Default:')
    expect(markup.indexOf('Nested worker depth')).toBeGreaterThan(
      markup.indexOf('Orchestration skill')
    )
    expect(matchesSettingsSearch('nested worker', getOrchestrationPaneSearchEntries())).toBe(true)
  })

  it('keeps the nested depth row visible when settings search routes to Orchestration', () => {
    useAppStore.setState({ settingsSearchQuery: 'Nested worker' })

    const markup = renderToStaticMarkup(<OrchestrationPane {...getPaneProps()} />)

    expect(markup).toContain('Nested worker depth')
    expect(markup).toContain('aria-label="Nested worker depth"')
  })

  it('keeps depth edits on this computer even when Settings shows a server', async () => {
    const rendered = await renderPane(undefined, {
      target: { kind: 'environment', environmentId: 'server-a' },
      available: true
    })
    expect(rendered.textContent).toContain('This setting applies to this computer.')
    const input = rendered.querySelector<HTMLInputElement>(
      'input[aria-label="Nested worker depth"]'
    )
    if (!input) {
      throw new Error('Nested worker depth input was not rendered')
    }

    await act(async () => {
      setNativeValue(input, '5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(mocks.updateSettings).toHaveBeenCalledWith({ nestedWorkerMaxDepth: 5 })

    mocks.updateSettings.mockClear()
    await act(async () => {
      setNativeValue(input, '2.5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(mocks.updateSettings).not.toHaveBeenCalled()
    expect(input.value).toBe('1')
  })

  it('shows worker heartbeats on by default and saves the opposite choice when toggled', async () => {
    const rendered = await renderPane()
    const toggle = rendered.querySelector<HTMLButtonElement>('[aria-label="Worker heartbeats"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('true')

    await act(async () => {
      toggle?.click()
    })
    expect(mocks.updateSettings).toHaveBeenCalledWith({ orchestrationHeartbeatsEnabled: false })
    expect(matchesSettingsSearch('heartbeat', getOrchestrationPaneSearchEntries())).toBe(true)
  })

  it('hides the heartbeat interval while heartbeats are off', async () => {
    const rendered = await renderPane({
      ...getDefaultSettings('/tmp'),
      orchestrationHeartbeatsEnabled: false
    })
    expect(rendered.textContent).not.toContain('Heartbeat interval')
  })

  it('saves a whole number of heartbeat minutes while heartbeats are on', async () => {
    const rendered = await renderPane()
    const input = rendered.querySelector<HTMLInputElement>('input[aria-label="Heartbeat interval"]')
    if (!input) {
      throw new Error('Heartbeat interval input was not rendered')
    }
    expect(input.value).toBe('5')
    await act(async () => {
      setNativeValue(input, '15')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(mocks.updateSettings).toHaveBeenCalledWith({ orchestrationHeartbeatIntervalMinutes: 15 })
  })

  it('keeps host-only nested depth out of paired web clients', () => {
    ;(globalThis as { __QUIRKY_WEB_CLIENT__?: boolean }).__QUIRKY_WEB_CLIENT__ = true
    const markup = renderToStaticMarkup(<OrchestrationPane {...getPaneProps()} />)

    expect(markup).not.toContain('Nested worker depth')
    expect(markup).not.toContain('Worker heartbeats')
    expect(
      matchesSettingsSearch(
        'nested worker',
        getOrchestrationPaneSearchEntries({ includeLocalRuntimeSettings: false })
      )
    ).toBe(false)
  })

  it('passes the install command, which also updates, without a manual-copy path', async () => {
    const rendered = await renderPane()

    expect(mocks.panelProps.at(-1)).toEqual(
      expect.objectContaining({ command: WINDOWS_INSTALL_COMMAND })
    )
    expect(mocks.panelProps.at(-1)?.installedCommand).toBeUndefined()

    expect(rendered.textContent).not.toContain('Prefer your own terminal?')
    expect(rendered.textContent).not.toContain('Copy update command')
    expect(rendered.textContent).not.toContain('Copy install command')
    expect(mocks.dialogProps).not.toContainEqual(expect.objectContaining({ mode: 'update' }))
    expect(mocks.dialogProps).not.toContainEqual(
      expect.objectContaining({
        command: INSTALL_COMMAND,
        open: true
      })
    )
  })

  it('keeps first-time manual copy on the install command', async () => {
    mocks.skillInstalled = false
    const rendered = await renderPane()

    expect(rendered.textContent).toContain('Prefer your own terminal?')
    expect(rendered.textContent).toContain('Copy install command')
    expect(rendered.textContent).not.toContain('Copy update command')

    const copyButton = Array.from(rendered.querySelectorAll('button')).find(
      (button) => button.textContent === 'Copy install command'
    )
    expect(copyButton).toBeDefined()

    await act(async () => {
      copyButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(mocks.dialogProps.at(-1)).toEqual(
      expect.objectContaining({
        command: WINDOWS_INSTALL_COMMAND,
        open: true
      })
    )
    expect(rendered.textContent).toContain(WINDOWS_INSTALL_COMMAND)
  })
})

// @vitest-environment happy-dom

import path from 'node:path'
import React, { type ReactNode, useState, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import type { SourceControlActionRecipe } from '../../../../shared/source-control-ai-actions'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { Repo } from '../../../../shared/repo-types'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

const mocks = vi.hoisted(() => ({
  ensureDetectedAgents: vi.fn(),
  ensureRemoteDetectedAgents: vi.fn(),
  ensureRuntimeDetectedAgents: vi.fn(),
  onOpenChange: vi.fn(),
  onSaveAgentDefault: vi.fn(),
  onLaunched: vi.fn(),
  onStart: vi.fn(),
  checkSourceControlAgentActionLaunch: vi.fn(),
  launchChatInNewTab: vi.fn(),
  chatLaunchRefusalText: vi.fn(() => 'Chat cannot start here.'),
  toastError: vi.fn()
}))
vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: ({
    value,
    onValueChange
  }: {
    value: { agent: string | null }
    onValueChange?: (pick: { agent: string; engine?: string }) => void
  }) =>
    React.createElement(
      'div',
      { 'data-agent-value': value.agent ?? '' },
      React.createElement(
        'button',
        {
          'data-pi-bolt-pick': 'true',
          onClick: () => onValueChange?.({ agent: 'chat', engine: PI_BOLT_AGENT_ID })
        },
        'Pi-Bolt'
      )
    )
}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
    open ? React.createElement('div', { 'data-dialog-open': 'true' }, children) : null,
  DialogContent: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  DialogDescription: ({ children }: { children?: ReactNode }) =>
    React.createElement('p', null, children),
  DialogFooter: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  DialogHeader: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  DialogTitle: ({ children }: { children?: ReactNode }) => React.createElement('h2', null, children)
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children?: ReactNode }) => React.createElement('div', null, children),
  SelectContent: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  SelectItem: ({ children, value }: { children?: ReactNode; value: string }) =>
    React.createElement('div', { 'data-select-item': value }, children),
  SelectTrigger: ({ children }: { children?: ReactNode }) =>
    React.createElement('button', null, children),
  SelectValue: () => React.createElement('span')
}))
vi.mock('../source-control/SourceControlActionVariableChips', () => ({
  SourceControlActionVariableChips: () => React.createElement('div')
}))
vi.mock('@/lib/source-control-agent-action-launch-check', () => ({
  checkSourceControlAgentActionLaunch: mocks.checkSourceControlAgentActionLaunch
}))
vi.mock('sonner', () => ({
  toast: { error: mocks.toastError }
}))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: mocks.launchChatInNewTab,
  chatLaunchRefusalText: mocks.chatLaunchRefusalText
}))
import { useAppStore, type AppState } from '@/store'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/local-runtime-capabilities'
import { SourceControlAgentActionDialog } from './SourceControlAgentActionDialog'
import { makeWorktree } from '@/store/slices/worktrees-slice-test-fixtures'
let container: HTMLDivElement
let root: Root
let initialState: AppState
function settingsWithGlobalRecipe(
  recipe: SourceControlActionRecipe | null = {
    agentId: 'codex',
    commandInputTemplate: '{basePrompt}',
    agentArgs: ''
  },
  disabledTuiAgents: GlobalSettings['disabledTuiAgents'] = []
): GlobalSettings {
  const base = getDefaultSettings(path.resolve('tmp'))
  return {
    ...base,
    defaultTuiAgent: 'codex',
    disabledTuiAgents,
    sourceControlAi: {
      ...base.sourceControlAi!,
      enabled: true,
      agentId: 'codex',
      customAgentCommand: '',
      actions: recipe ? { resolveConflicts: recipe } : {}
    }
  }
}
function repoWithSavedRecipe(
  agentArgs = '',
  connectionId: string | null = null,
  executionHostId: Repo['executionHostId'] = undefined
): Repo {
  return {
    id: 'repo-1',
    path: '/repo-1',
    displayName: 'Repo 1',
    badgeColor: 'blue',
    addedAt: 0,
    connectionId,
    executionHostId,
    sourceControlAi: {
      enabled: true,
      actionOverrides: {
        resolveConflicts: {
          agentId: 'codex',
          commandInputTemplate: '{basePrompt}',
          agentArgs
        }
      }
    }
  }
}
function resetStore(settings: GlobalSettings, repos: Repo[] = []): void {
  useAppStore.setState(
    {
      ...initialState,
      settings,
      repos,
      ensureDetectedAgents: mocks.ensureDetectedAgents,
      ensureRemoteDetectedAgents: mocks.ensureRemoteDetectedAgents,
      ensureRuntimeDetectedAgents: mocks.ensureRuntimeDetectedAgents
    },
    true
  )
}
function renderControlledDialog(
  overrides: Partial<React.ComponentProps<typeof SourceControlAgentActionDialog>> = {},
  options: { strictMode?: boolean } = {}
): void {
  function Harness(): React.JSX.Element {
    const [open, setOpen] = useState(true)
    return (
      <SourceControlAgentActionDialog
        open={open}
        onOpenChange={(nextOpen) => {
          mocks.onOpenChange(nextOpen)
          setOpen(nextOpen)
        }}
        actionId="resolveConflicts"
        title="Launch agent"
        description="Review the launch recipe before starting."
        baseCommandInput="Resolve conflicts."
        savedCommandInputTemplate="{basePrompt}"
        savedAgentArgs=""
        launchSource="source_control_recovery"
        savedAgentId="codex"
        onSaveAgentDefault={mocks.onSaveAgentDefault}
        onLaunched={mocks.onLaunched}
        onStart={mocks.onStart}
        {...overrides}
      />
    )
  }

  act(() => {
    root.render(
      options.strictMode ? (
        <React.StrictMode>
          <Harness />
        </React.StrictMode>
      ) : (
        <Harness />
      )
    )
  })
}

async function flushEffects(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}
describe('SourceControlAgentActionDialog', () => {
  beforeEach(() => {
    setLocalRuntimeCapabilitiesForTests(null)
    ;(
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    initialState = useAppStore.getState()
    vi.clearAllMocks()
    mocks.ensureDetectedAgents.mockResolvedValue(['codex'])
    mocks.ensureRemoteDetectedAgents.mockResolvedValue(['codex'])
    mocks.ensureRuntimeDetectedAgents.mockResolvedValue(['codex'])
    mocks.onStart.mockResolvedValue(true)
    mocks.checkSourceControlAgentActionLaunch.mockReturnValue({ ok: true })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    resetStore(settingsWithGlobalRecipe())
  })
  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    useAppStore.setState(initialState, true)
    setLocalRuntimeCapabilitiesForTests(null)
  })
  it('hides the dialog and auto-starts once when the saved global launch recipe matches', async () => {
    renderControlledDialog()
    expect(container.textContent).not.toContain('Launch agent')
    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(mocks.onOpenChange).toHaveBeenCalledWith(false))
    expect(mocks.ensureDetectedAgents).toHaveBeenCalledTimes(1)
    expect(mocks.onStart).toHaveBeenCalledWith({
      agent: 'codex',
      commandInput: 'Resolve conflicts.',
      agentArgs: '',
      launchOptions: {}
    })
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Launch agent')
  })
  it('hides the dialog and auto-starts once when the saved repo launch recipe matches', async () => {
    resetStore(
      settingsWithGlobalRecipe({ agentId: 'claude', commandInputTemplate: '{basePrompt}' }),
      [repoWithSavedRecipe()]
    )
    renderControlledDialog({ repoId: 'repo-1' })
    expect(container.textContent).not.toContain('Launch agent')
    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(mocks.onOpenChange).toHaveBeenCalledWith(false))
    expect(mocks.ensureDetectedAgents).toHaveBeenCalledTimes(1)
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Launch agent')
  })
  it('keeps saved arguments on a prospective SSH terminal launch', async () => {
    setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
    const recipe = {
      agentId: 'codex' as const,
      commandInputTemplate: '{basePrompt}',
      agentArgs: '--model saved'
    }
    resetStore(settingsWithGlobalRecipe(null), [
      repoWithSavedRecipe('--model saved', 'build-box', 'ssh:build-box')
    ])

    renderControlledDialog({
      repoId: 'repo-1',
      connectionId: 'build-box',
      savedAgentArgs: recipe.agentArgs
    })

    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    expect(mocks.onStart).toHaveBeenCalledWith({
      agent: 'codex',
      commandInput: 'Resolve conflicts.',
      agentArgs: '--model saved',
      launchOptions: {}
    })
  })
  // Why (#21429): a paired server's workspace has no SSH connection on this client; its agents
  // are on the server, and this client's own list says nothing about them.
  it('detects agents on the paired server that owns the workspace', async () => {
    mocks.ensureDetectedAgents.mockResolvedValue([])
    resetStore(settingsWithGlobalRecipe(), [repoWithSavedRecipe('', null, 'runtime:env-1')])
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [makeWorktree({ id: 'repo-1::wt-1', repoId: 'repo-1' })] }
    })

    renderControlledDialog({ repoId: 'repo-1', worktreeId: 'repo-1::wt-1', connectionId: null })

    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    expect(mocks.ensureRuntimeDetectedAgents).toHaveBeenCalledWith('env-1', 'repo-1::wt-1')
    expect(mocks.ensureDetectedAgents).not.toHaveBeenCalled()
  })
  it('keeps saved arguments on a local launch even where a chat could run', async () => {
    setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
    const recipe = {
      agentId: 'codex' as const,
      commandInputTemplate: '{basePrompt}',
      agentArgs: '--model saved'
    }
    resetStore(settingsWithGlobalRecipe(recipe), [])

    renderControlledDialog({ savedAgentArgs: recipe.agentArgs })

    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    expect(mocks.onStart).toHaveBeenCalledWith({
      agent: 'codex',
      commandInput: 'Resolve conflicts.',
      agentArgs: '--model saved',
      launchOptions: {}
    })
  })
  it('renders the form and does not auto-start when the saved launch recipe mismatches', async () => {
    resetStore(
      settingsWithGlobalRecipe({ agentId: 'claude', commandInputTemplate: '{basePrompt}' })
    )
    renderControlledDialog()
    await vi.waitFor(() => expect(mocks.ensureDetectedAgents).toHaveBeenCalledTimes(1))
    await flushEffects()
    expect(mocks.onStart).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Launch agent')
    expect(container.textContent).toContain('Save & start agent')
  })
  it('reveals the form with status copy when the saved agent is unavailable', async () => {
    mocks.ensureDetectedAgents.mockResolvedValue([])
    resetStore(settingsWithGlobalRecipe())
    renderControlledDialog()
    expect(container.textContent).not.toContain('Launch agent')
    await vi.waitFor(() =>
      expect(container.textContent?.toLowerCase()).toContain('not enabled or was not detected')
    )
    expect(mocks.onStart).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Launch agent')
  })
  it('reveals the dialog and remains open when auto-start fails', async () => {
    mocks.onStart.mockResolvedValue(false)
    renderControlledDialog()
    expect(container.textContent).not.toContain('Launch agent')
    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(container.textContent).toContain('Launch agent'))
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onOpenChange).not.toHaveBeenCalledWith(false)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('keeps prompt editing available when async auto-start delivery fails', async () => {
    mocks.onStart.mockImplementation(async () => {
      await Promise.resolve()
      return false
    })
    renderControlledDialog({
      baseCommandInput: 'Resolve queued comments.',
      savedCommandInputTemplate: '{basePrompt}'
    })
    expect(container.textContent).not.toContain('Launch agent')
    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(container.textContent).toContain('Launch agent'))

    expect(container.querySelector('textarea')?.value).toContain('{basePrompt}')
    expect(container.textContent).toContain('Start agent')
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('does not auto-start when a saved receipt appears after the dialog is already open', async () => {
    let setSavedAgentId: (agent: TuiAgent | null) => void = () => {}

    function Harness(): React.JSX.Element {
      const [savedAgentId, setNextSavedAgentId] = useState<TuiAgent | null>(null)
      setSavedAgentId = setNextSavedAgentId
      return (
        <SourceControlAgentActionDialog
          open
          onOpenChange={mocks.onOpenChange}
          actionId="resolveConflicts"
          title="Launch agent"
          description="Review the launch recipe before starting."
          baseCommandInput="Resolve conflicts."
          savedCommandInputTemplate="{basePrompt}"
          savedAgentArgs=""
          launchSource="source_control_recovery"
          savedAgentId={savedAgentId}
          onSaveAgentDefault={mocks.onSaveAgentDefault}
          onLaunched={mocks.onLaunched}
          onStart={mocks.onStart}
        />
      )
    }
    act(() => {
      root.render(<Harness />)
    })
    await vi.waitFor(() => expect(container.textContent).toContain('Launch agent'))
    act(() => {
      setSavedAgentId('codex')
    })
    await flushEffects()
    expect(mocks.onStart).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Launch agent')
  })
  it('does not double-start during StrictMode effect replay', async () => {
    renderControlledDialog({}, { strictMode: true })

    await vi.waitFor(() => expect(mocks.onStart).toHaveBeenCalledTimes(1))
    await flushEffects()
    expect(mocks.onStart).toHaveBeenCalledTimes(1)
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
  })

  // Why: a Pi-Bolt pick must start through the chat route with the edited
  // prompt, never through the caller's terminal onStart, and the terminal
  // arguments and save-recipe controls must disappear for it.
  it('starts a Pi-Bolt pick through chat instead of the terminal onStart', async () => {
    mocks.launchChatInNewTab.mockResolvedValue({
      kind: 'opened',
      tabId: 'chat-1',
      launch: { surface: { kind: 'local-chat', tabId: 'chat-1' } }
    })
    const worktreeId = 'repo-1::wt-1'
    resetStore(settingsWithGlobalRecipe(null), [
      { ...repoWithSavedRecipe(), sourceControlAi: undefined }
    ])
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1' })] }
    })
    renderControlledDialog({
      worktreeId,
      groupId: worktreeId,
      repoId: 'repo-1',
      connectionId: null
    })
    await vi.waitFor(() => expect(container.textContent).toContain('Launch agent'))

    const pickButton = container.querySelector('[data-pi-bolt-pick]')
    expect(pickButton).not.toBeNull()
    await act(async () => {
      pickButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await vi.waitFor(() =>
      expect(container.querySelector('[data-agent-value]')?.getAttribute('data-agent-value')).toBe(
        'chat'
      )
    )
    expect(container.querySelector('#source-control-agent-agent-args')).toBeNull()
    expect(container.textContent).not.toContain('Save this prompt')

    const startButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Start agent')
    )
    await vi.waitFor(() => expect(startButton?.disabled).toBe(false))
    await act(async () => {
      startButton?.click()
    })

    await vi.waitFor(() => expect(mocks.launchChatInNewTab).toHaveBeenCalledTimes(1))
    expect(mocks.launchChatInNewTab).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'repo-1::wt-1',
        engine: PI_BOLT_AGENT_ID,
        prompt: 'Resolve conflicts.',
        promptDelivery: 'submit-after-ready'
      })
    )
    expect(mocks.onStart).not.toHaveBeenCalled()
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(mocks.onLaunched).toHaveBeenCalledTimes(1))
  })
})

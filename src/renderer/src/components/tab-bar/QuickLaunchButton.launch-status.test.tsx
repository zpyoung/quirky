// @vitest-environment happy-dom

import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredLaunchState } from '@/lib/structured-agent-session-launch-registry'
import type { StructuredLaunchAttempt } from '@/lib/structured-agent-session-launch-request'
import type { NewTabAgentMenuRow } from '@/lib/new-tab-agent-menu-rows'
import type { UseDetectedAgentsResult } from '@/hooks/useDetectedAgents'
import type { NewTabAgentMenuModel } from './use-new-tab-agent-menu-rows'

vi.mock('./NewAgentLaunchMenu', () => ({
  NewAgentLaunchMenu: ({
    model,
    runLaunch,
    disabled
  }: {
    model: NewTabAgentMenuModel
    runLaunch: (row: NewTabAgentMenuRow) => void
    disabled?: boolean
  }) =>
    model.state === 'settled'
      ? model.rows.map((row) =>
          row.kind === 'chat-unavailable' ? null : (
            <button
              key={row.kind === 'chat' ? 'chat' : row.agent}
              type="button"
              title={
                row.kind === 'chat'
                  ? 'Start a new chat'
                  : `Launch ${row.agent === 'claude' ? 'Claude' : 'Codex'} in a new terminal`
              }
              aria-disabled={disabled ? 'true' : 'false'}
              onClick={() => runLaunch(row)}
            />
          )
        )
      : null
}))

vi.mock('@/hooks/useDetectedAgents', () => ({
  useDetectedAgents: () => ({ detectedIds: ['claude', 'codex'] })
}))
vi.mock('@/hooks/useShortcutLabel', () => ({ useOptionalShortcutLabel: () => null }))
vi.mock('@/store', () => {
  const state = {
    settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [] },
    worktreesByRepo: {},
    repos: [],
    activeWorktreeId: 'worktree-1',
    tabsByWorktree: { 'worktree-1': [{ id: 'starting-tab', ptyId: null }] },
    ptyIdsByTabId: {},
    openSettingsPage: vi.fn(),
    openSettingsTarget: vi.fn()
  }
  const useAppStore = Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state
  })
  return { useAppStore }
})
vi.mock('@/lib/agent-catalog', () => ({
  getAgentCatalog: () => [
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' }
  ],
  AgentIcon: ({ agent }: { agent: string }) => <span>{agent}</span>,
  ChatProviderIcon: ({ engine }: { engine: string | null }) => (
    <span data-chat-icon={engine ?? 'plain'} />
  )
}))
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenuItem: ({
    children,
    disabled,
    title,
    onSelect
  }: { children: ReactNode } & DivProps) => (
    <div aria-disabled={disabled ? 'true' : 'false'} title={title} onClick={onSelect}>
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuShortcut: ({ children }: { children: ReactNode }) => <span>{children}</span>
}))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace('{{value0}}', values?.value0 ?? '')
}))
const launchMock = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
const toastMessage = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({
  toast: { error: toastError, message: toastMessage, success: vi.fn() }
}))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({ launchAgentInNewTab: launchMock }))
const chatLaunchMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: chatLaunchMock,
  chatLaunchRefusalText: () => 'refused'
}))

type DivProps = { disabled?: boolean; title?: string; onSelect?: () => void }

import { QuickLaunchAgentMenuItems, ProjectedAgentMenuItems } from './QuickLaunchButton'
import { useTabBarCreateMenuController } from './use-tab-bar-create-menu-controller'
import * as menuRows from './use-new-tab-agent-menu-rows'
import {
  resetStructuredAgentLaunchRegistryForTests,
  setStructuredLaunchState
} from '@/lib/structured-agent-session-launch-registry'

const WORKTREE_ID = 'worktree-1'

const DETECTION: UseDetectedAgentsResult = {
  detectedIds: ['claude', 'codex'],
  detectionFailed: false,
  needsServerUpdate: false,
  isLoading: false,
  isRefreshing: false,
  refresh: async () => ['claude', 'codex']
}

function showRows(rows: NewTabAgentMenuRow[]): void {
  vi.spyOn(menuRows, 'useNewTabAgentMenuRows').mockReturnValue({
    state: 'settled',
    rows,
    detection: DETECTION
  })
}

it('gives static/search no agent actions while loading, retaining settings and generic terminal', () => {
  const model = vi
    .spyOn(menuRows, 'useNewTabAgentMenuRows')
    .mockReturnValue({ state: 'loading', placeholderCount: 2 })
  render(
    <QuickLaunchAgentMenuItems
      worktreeId={WORKTREE_ID}
      groupId="group-1"
      onFocusTerminal={vi.fn()}
    />
  )
  const controller = renderHook(() =>
    useTabBarCreateMenuController({
      worktreeId: WORKTREE_ID,
      resolvedGroupId: 'group-1',
      terminalOnly: false,
      mobileEmulatorEnabled: false,
      managedBrowserCreationEnabled: false,
      mobileEmulatorCreationEnabled: false,
      workspaceHasSimulatorTab: false,
      showWindowsShellMenu: false,
      projectRuntimeShellMenuMode: null,
      defaultWindowsShell: 'powershell',
      defaultWindowsPowerShellImplementation: 'auto',
      agentDetectionTarget: { kind: 'local' },
      windowsTerminalCapabilities: {
        wslAvailable: false,
        wslDistros: [],
        pwshAvailable: false,
        gitBashAvailable: false,
        hostPlatform: null,
        isLoading: false
      },
      onNewTerminalTab: vi.fn(),
      onNewBrowserTab: vi.fn()
    })
  )
  expect(controller.result.current.agentLaunchOptions).toEqual([])
  expect(
    controller.result.current.createMenuOptions.some((option) => option.kind === 'new-terminal')
  ).toBe(true)
  expect(document.querySelector('[title]')).toBeNull()
  expect(document.body.textContent).toContain('Agent settings')
  model.mockRestore()
})

it('keeps the inventory failure visible when the launch host cannot be reached', () => {
  render(
    <ProjectedAgentMenuItems
      worktreeId={WORKTREE_ID}
      runLaunch={vi.fn()}
      model={{
        state: 'settled',
        rows: [{ kind: 'chat-unavailable', reason: 'check-failed' }],
        detection: {
          detectedIds: null,
          detectionFailed: true,
          needsServerUpdate: false,
          isLoading: false,
          isRefreshing: false,
          refresh: async () => []
        }
      }}
    />
  )
  expect(document.body.textContent).toContain('reach this workspace')
  expect(document.querySelector('[title]')).toBeNull()
})

function registerLaunch(
  agent: 'claude' | 'codex',
  outcome: 'pending' | 'failed',
  attempt: StructuredLaunchAttempt = {
    kind: 'first',
    requestId: `${agent}-pick`,
    stagedPrompt: null
  }
): void {
  const sessionId = `${agent}-session`
  setStructuredLaunchState({
    identity: `${agent}:${WORKTREE_ID}`,
    intent: {
      worktreeId: WORKTREE_ID,
      sessionId,
      executionHostId: 'local',
      target: { kind: 'local' },
      agent,
      params: {
        envelope: {
          sessionId,
          clientOperationId: `operation-${sessionId}`,
          expectedRuntimeFence: null,
          payloadFingerprint: `fingerprint-${sessionId}`
        },
        worktree: `id:${WORKTREE_ID}`,
        agent
      }
    },
    promptDelivery: undefined,
    callers: {
      outcome,
      attempt,
      entries: new Set(),
      promptDeliveryResults: new Set(),
      onSettled: () => undefined
    },
    promise: new Promise(() => undefined),
    visibilityUnknown: false,
    cancelled: false,
    selection: { held: {} }
  } satisfies StructuredLaunchState)
}

function agentRowDisabled(label: string): string | null | undefined {
  return document
    .querySelector(`[title="Launch ${label} in a new terminal"]`)
    ?.getAttribute('aria-disabled')
}

const TERMINAL_ROWS: NewTabAgentMenuRow[] = [
  { kind: 'chat', engine: 'claude' },
  { kind: 'terminal', agent: 'claude' },
  { kind: 'terminal', agent: 'codex' }
]

describe('QuickLaunchAgentMenuItems launches', () => {
  beforeEach(() => {
    localStorage.clear()
    resetStructuredAgentLaunchRegistryForTests()
    chatLaunchMock.mockReset()
    launchMock.mockClear()
    showRows(TERMINAL_ROWS)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  // Each pick is its own request, so a chat starting, failing or retrying never blocks one.
  it('keeps every agent launchable while chats start, fail or retry', () => {
    registerLaunch('claude', 'pending')
    registerLaunch('codex', 'failed')

    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
      />
    )
    expect(agentRowDisabled('Claude')).toBe('false')
    expect(agentRowDisabled('Codex')).toBe('false')
    cleanup()

    registerLaunch('codex', 'pending', { kind: 'retry' })
    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
        prompt="review notes"
      />
    )
    expect(agentRowDisabled('Codex')).toBe('false')
  })

  it('gives each pick its own request, so a second pick opens its own chat', () => {
    launchMock.mockReset()
    launchMock.mockReturnValue({
      surface: { kind: 'host-published' }
    })
    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
        prompt="review notes"
      />
    )
    const codexRow = document.querySelector('[title="Launch Codex in a new terminal"]')!
    fireEvent.click(codexRow)
    fireEvent.click(codexRow)

    const requestIds = launchMock.mock.calls.map(([args]) => args.requestId)
    expect(requestIds).toHaveLength(2)
    expect(requestIds[0]).toEqual(expect.any(String))
    expect(requestIds[1]).not.toBe(requestIds[0])
  })

  // Why: the notes menu holds what it sent until this result, so a second send leaves them out.
  it('hands the notes to an agent terminal and to a new chat alike', async () => {
    showRows([
      { kind: 'chat', engine: 'codex', executionHostId: 'runtime:server' },
      { kind: 'terminal', agent: 'codex', executionHostId: 'runtime:server' }
    ])
    launchMock.mockReset()
    const delivery = Promise.resolve({ delivered: true, failureNotified: false })
    launchMock.mockReturnValue({
      surface: { kind: 'host-published' },
      promptDeliveryResult: delivery
    })
    chatLaunchMock.mockResolvedValue({
      kind: 'opened',
      tabId: null,
      launch: { surface: { kind: 'host-published' }, promptDeliveryResult: delivery }
    })
    const onPromptHandedOff = vi.fn()

    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
        prompt="review notes"
        promptDelivery="submit-after-ready"
        onPromptHandedOff={onPromptHandedOff}
      />
    )
    fireEvent.click(document.querySelector('[title="Launch Codex in a new terminal"]')!)

    expect(launchMock).toHaveBeenCalledOnce()
    expect(launchMock.mock.calls[0][0]).toMatchObject({
      requestedSurface: 'terminal',
      selectedExecutionHostId: 'runtime:server',
      prompt: 'review notes',
      promptDelivery: 'submit-after-ready',
      promptKeptByCaller: true,
      groupId: 'group-1'
    })
    expect(onPromptHandedOff).toHaveBeenCalledOnce()
    await expect(onPromptHandedOff.mock.calls[0][0]).resolves.toEqual({ delivered: true })

    fireEvent.click(document.querySelector('[title="Start a new chat"]')!)
    expect(launchMock).toHaveBeenCalledOnce()
    expect(chatLaunchMock).toHaveBeenCalledOnce()
    expect(chatLaunchMock.mock.calls[0][0]).toMatchObject({
      worktreeId: WORKTREE_ID,
      groupId: 'group-1',
      engine: 'codex',
      selectedExecutionHostId: 'runtime:server',
      prompt: 'review notes',
      promptDelivery: 'submit-after-ready',
      promptKeptByCaller: true
    })
    await vi.waitFor(() => expect(onPromptHandedOff).toHaveBeenCalledTimes(2))
  })

  it('opens a chat on the engine the row names, with no prompt by default', () => {
    chatLaunchMock.mockResolvedValue({ kind: 'refused', reason: 'remote-execution-host' })
    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
      />
    )

    fireEvent.click(document.querySelector('[title="Start a new chat"]')!)

    expect(chatLaunchMock).toHaveBeenCalledOnce()
    const args = chatLaunchMock.mock.calls[0][0]
    expect(args).toMatchObject({ worktreeId: WORKTREE_ID, engine: 'claude' })
    expect(args).not.toHaveProperty('prompt')
    expect(launchMock).not.toHaveBeenCalled()
  })

  it('draws the Chat row icon with the row engine as its badge', () => {
    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
      />
    )

    const chatRow = document.querySelector('[title="Start a new chat"]')
    expect(chatRow?.querySelector('[data-chat-icon="claude"]')).not.toBeNull()
  })

  it('says why a chat that cannot start here did not', async () => {
    chatLaunchMock.mockResolvedValue({ kind: 'refused', reason: 'remote-execution-host' })
    toastError.mockClear()
    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
      />
    )

    fireEvent.click(document.querySelector('[title="Start a new chat"]')!)

    await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith('refused'))
  })

  // The notes keep their text, so they are the one place that says it did not go.
  it('tells the notes menu once why its notes did not reach the new agent', async () => {
    launchMock.mockReturnValue({
      surface: { kind: 'host-published' },
      promptDeliveryResult: Promise.resolve({
        delivered: false,
        failureNotified: false,
        unconfirmed: true
      })
    })
    toastError.mockClear()

    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
        prompt="review notes"
        promptDelivery="submit-after-ready"
        onPromptHandedOff={vi.fn()}
      />
    )
    fireEvent.click(document.querySelector('[title="Launch Codex in a new terminal"]')!)

    await vi.waitFor(() => expect(toastError).toHaveBeenCalledOnce())
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("Couldn't send to"), {
      description: expect.stringContaining("Quirky couldn't confirm your message reached the agent")
    })
  })

  // Why: the pane's own spawn reports a real failure; a terminal still starting is not one.
  it("says nothing while a new tab's terminal is still starting", async () => {
    vi.useFakeTimers()
    try {
      launchMock.mockReturnValue({ surface: { kind: 'local-terminal', tabId: 'starting-tab' } })
      toastError.mockClear()
      toastMessage.mockClear()
      render(
        <QuickLaunchAgentMenuItems
          worktreeId={WORKTREE_ID}
          groupId="group-1"
          onFocusTerminal={vi.fn()}
        />
      )
      fireEvent.click(document.querySelector('[title="Launch Codex in a new terminal"]')!)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(toastMessage).not.toHaveBeenCalled()
      expect(toastError).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts no agent when the menu has nothing left to send', () => {
    launchMock.mockClear()
    render(
      <QuickLaunchAgentMenuItems
        worktreeId={WORKTREE_ID}
        groupId="group-1"
        onFocusTerminal={vi.fn()}
        prompt=""
        disabled
      />
    )

    expect(agentRowDisabled('Codex')).toBe('true')
    fireEvent.click(document.querySelector('[title="Launch Codex in a new terminal"]')!)
    expect(launchMock).not.toHaveBeenCalled()
  })
})

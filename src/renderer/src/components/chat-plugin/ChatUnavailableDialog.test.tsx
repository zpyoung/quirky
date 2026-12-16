// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { ChatUnavailableDialog } from './ChatUnavailableDialog'
import {
  closeChatUnavailableDialog,
  enableChatAndRelaunch,
  getChatUnavailableDialogState,
  reportChatLaunchRefusal,
  startRefusedChatInTerminal
} from './chat-unavailable-dialog-store'

const mocks = vi.hoisted(() => ({
  launchChat: vi.fn(),
  launchAgent: vi.fn(),
  resolveDefaultAgent: vi.fn(),
  loadDetected: vi.fn(),
  listRunnable: vi.fn(),
  openSettings: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: mocks.launchChat,
  chatLaunchRefusalText: (reason: string) => `refused: ${reason}`
}))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({ launchAgentInNewTab: mocks.launchAgent }))
vi.mock('@/lib/agent-tab-shortcuts', () => ({
  resolveDefaultAgentForWorktreeNewTab: mocks.resolveDefaultAgent
}))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  loadDetectedAgentsForWorktree: mocks.loadDetected
}))
vi.mock('@/lib/runnable-chat-engines', () => ({ listRunnableChatEngines: mocks.listRunnable }))
vi.mock('./open-chat-plugin-settings', () => ({ openChatPluginSettings: mocks.openSettings }))

const updateSettings = vi.fn(async (updates: { chatPluginEnabled?: boolean }) => {
  useAppStore.setState((state) => ({ settings: { ...state.settings!, ...updates } }))
})

function setChatEnabled(enabled: boolean): void {
  useAppStore.setState({
    settings: { ...useAppStore.getState().settings!, chatPluginEnabled: enabled },
    updateSettingsOrThrow: updateSettings
  })
}

describe('ChatUnavailableDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.launchAgent.mockReturnValue({ surface: { kind: 'local-terminal' } })
    mocks.resolveDefaultAgent.mockResolvedValue('claude')
    mocks.loadDetected.mockResolvedValue([])
    mocks.listRunnable.mockReturnValue([])
    useAppStore.setState({ settings: { ...useAppStore.getState().settings! } })
    setChatEnabled(false)
  })

  afterEach(() => {
    act(() => closeChatUnavailableDialog())
    cleanup()
  })

  it('opens for a disabled Chat and starts nothing by itself', () => {
    render(<ChatUnavailableDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()

    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'chat-disabled' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(
      screen.getByText('Chat is disabled. Enable it, or start a separate terminal session.')
    ).toBeTruthy()
    expect(mocks.launchChat).not.toHaveBeenCalled()
    expect(mocks.launchAgent).not.toHaveBeenCalled()
  })

  it('shows the incompatible-host state without an Enable Chat action', () => {
    render(<ChatUnavailableDialog />)

    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'runtime-capability' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    expect(screen.getByText(/This host can’t open Chat\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Enable Chat' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start in terminal' })).toBeTruthy()
  })

  it('keeps the toast for every other refusal and opens no dialog', () => {
    render(<ChatUnavailableDialog />)

    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'remote-execution-host' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    expect(mocks.toastError).toHaveBeenCalledWith('refused: remote-execution-host')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(getChatUnavailableDialogState()).toBeNull()
  })

  it('Enable Chat turns Chat on, then reruns the original request', async () => {
    mocks.launchChat.mockResolvedValue({ kind: 'opened', tabId: 't', launch: {} })
    const focusIntent = { request: vi.fn(), cancel: vi.fn() }
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'chat-disabled' },
        {
          worktreeId: 'wt-1',
          groupId: 'group-1',
          prompt: 'review the diff',
          focusIntent
        }
      )
    )

    await userEvent.click(screen.getByRole('button', { name: 'Enable Chat' }))

    expect(updateSettings).toHaveBeenCalledWith({ chatPluginEnabled: true })
    expect(mocks.launchChat).toHaveBeenCalledOnce()
    const rerun = mocks.launchChat.mock.calls[0][0]
    expect(rerun).toMatchObject({
      worktreeId: 'wt-1',
      groupId: 'group-1',
      prompt: 'review the diff'
    })
    expect(rerun).not.toHaveProperty('focusIntent')
    expect(updateSettings.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.launchChat.mock.invocationCallOrder[0]
    )
    expect(getChatUnavailableDialogState()).toBeNull()
  })

  it('checks host support while the rerun waits, then reports an incompatible host', async () => {
    let finish: (value: unknown) => void = () => undefined
    mocks.launchChat.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'chat-disabled' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    await userEvent.click(screen.getByRole('button', { name: 'Enable Chat' }))
    expect(screen.getByText(/Checking Chat support on/)).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Plugin settings' }).disabled
    ).toBe(true)

    await act(async () => finish({ kind: 'refused', reason: 'runtime-capability' }))

    expect(screen.getByText(/This host can’t open Chat\./)).toBeTruthy()
  })

  it('toasts and closes when the rerun is refused for another reason', async () => {
    mocks.launchChat.mockResolvedValue({ kind: 'refused', reason: 'project-runtime' })
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'chat-disabled' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    await userEvent.click(screen.getByRole('button', { name: 'Enable Chat' }))

    expect(mocks.toastError).toHaveBeenCalledWith('refused: project-runtime')
    expect(getChatUnavailableDialogState()).toBeNull()
  })

  it('Plugin settings closes the dialog and opens the Chat row', async () => {
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'chat-disabled' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    await userEvent.click(screen.getByRole('button', { name: 'Plugin settings' }))

    expect(mocks.openSettings).toHaveBeenCalledOnce()
    expect(getChatUnavailableDialogState()).toBeNull()
    expect(mocks.launchChat).not.toHaveBeenCalled()
  })

  it('Start in terminal launches the same agent and workspace in a terminal', async () => {
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'chat-disabled' },
        {
          worktreeId: 'wt-1',
          groupId: 'group-1',
          engine: 'codex'
        }
      )
    )

    await userEvent.click(screen.getByRole('button', { name: 'Start in terminal' }))

    expect(mocks.launchAgent).toHaveBeenCalledOnce()
    expect(mocks.launchAgent.mock.calls[0][0]).toMatchObject({
      requestedSurface: 'terminal',
      agent: 'codex',
      worktreeId: 'wt-1',
      groupId: 'group-1'
    })
    expect(mocks.launchChat).not.toHaveBeenCalled()
    expect(updateSettings).not.toHaveBeenCalled()
    expect(getChatUnavailableDialogState()).toBeNull()
  })

  it('Start in terminal falls back to the workspace default agent when none was named', async () => {
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal(
        { kind: 'refused', reason: 'runtime-capability' },
        {
          worktreeId: 'wt-1'
        }
      )
    )

    await userEvent.click(screen.getByRole('button', { name: 'Start in terminal' }))

    expect(mocks.launchAgent.mock.calls[0][0]).toMatchObject({ agent: 'claude' })
  })

  it('Start in terminal uses the New Chat engine when the request names none', async () => {
    mocks.listRunnable.mockReturnValue(['codex', 'claude'])
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings!,
        newChatEngine: { agent: 'codex' }
      }
    })
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal({ kind: 'refused', reason: 'chat-disabled' }, { worktreeId: 'wt-1' })
    )

    await userEvent.click(screen.getByRole('button', { name: 'Start in terminal' }))

    expect(mocks.launchAgent.mock.calls[0][0]).toMatchObject({ agent: 'codex' })
    expect(mocks.resolveDefaultAgent).not.toHaveBeenCalled()
  })

  it('keeps the dialog and reruns nothing when Chat cannot be enabled', async () => {
    updateSettings.mockRejectedValueOnce(new Error('disk full'))
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal({ kind: 'refused', reason: 'chat-disabled' }, { worktreeId: 'wt-1' })
    )

    await userEvent.click(screen.getByRole('button', { name: 'Enable Chat' }))

    expect(mocks.launchChat).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('Couldn’t update Chat: disk full')
    expect(getChatUnavailableDialogState()?.status).toBe('default')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Enable Chat' }).disabled).toBe(
      false
    )
  })

  it('returns to the dialog with the failure when the rerun throws', async () => {
    mocks.launchChat.mockRejectedValue(new Error('host gone'))
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal({ kind: 'refused', reason: 'chat-disabled' }, { worktreeId: 'wt-1' })
    )

    await userEvent.click(screen.getByRole('button', { name: 'Enable Chat' }))

    expect(mocks.toastError).toHaveBeenCalledWith('Couldn’t update Chat: host gone')
    expect(getChatUnavailableDialogState()?.status).toBe('default')
  })

  it('ignores Start in terminal and a second Enable Chat while a rerun is loading', async () => {
    let finish: (value: unknown) => void = () => undefined
    mocks.launchChat.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render(<ChatUnavailableDialog />)
    act(() =>
      reportChatLaunchRefusal({ kind: 'refused', reason: 'chat-disabled' }, { worktreeId: 'wt-1' })
    )
    await userEvent.click(screen.getByRole('button', { name: 'Enable Chat' }))

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Start in terminal' }).disabled
    ).toBe(true)
    await act(async () => {
      await startRefusedChatInTerminal()
      await enableChatAndRelaunch()
    })
    expect(mocks.launchAgent).not.toHaveBeenCalled()
    expect(mocks.launchChat).toHaveBeenCalledOnce()
    expect(getChatUnavailableDialogState()?.status).toBe('loading')

    await act(async () => finish({ kind: 'opened', tabId: 't', launch: {} }))
    expect(getChatUnavailableDialogState()).toBeNull()
  })
})

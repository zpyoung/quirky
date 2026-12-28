import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'

const launchAgentInNewTab = vi.hoisted(() => vi.fn())
const launchChatInNewTab = vi.hoisted(() => vi.fn())
const writeClipboardText = vi.hoisted(() => vi.fn(async () => undefined))
const ensureDetectedAgentsForWorktree = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }))
const store: { settings: { disabledTuiAgents: string[] } } = vi.hoisted(() => ({
  settings: { disabledTuiAgents: [] }
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => store } }))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({ launchAgentInNewTab }))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab,
  chatLaunchRefusalText: (reason: string) => `refused:${reason}`
}))
vi.mock('@/lib/agent-catalog', () => ({
  getAgentLabel: (agent: string) => (agent === 'codex' ? 'Codex' : 'Claude')
}))
vi.mock('@/lib/agent-detection-target-inventory', () => ({ ensureDetectedAgentsForWorktree }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, string>) =>
    Object.entries(values ?? {}).reduce(
      (message, [key, value]) => message.replace(`{{${key}}}`, value),
      fallback
    )
}))

describe('launchAgentSessionContinuation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.settings.disabledTuiAgents = []
    ensureDetectedAgentsForWorktree.mockResolvedValue(['claude', 'codex'])
    launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-new' },
      promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
    })
    writeClipboardText.mockClear()
    vi.stubGlobal('window', {
      api: {
        ui: { writeClipboardText }
      }
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('launches any detected target Agent in the same workspace and cwd', async () => {
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await expect(
      launchAgentSessionContinuation({
        agent: 'claude',
        prompt: 'continue the unfinished task',
        worktreeId: 'wt-1',
        groupId: 'group-1',
        initialCwd: '/repo/worktree/packages/app',
        launchSource: 'terminal_context_menu'
      })
    ).resolves.toBe(true)

    expect(launchAgentInNewTab).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'claude',
        worktreeId: 'wt-1',
        groupId: 'group-1',
        initialCwd: '/repo/worktree/packages/app',
        promptDelivery: 'draft'
      })
    )
  })

  it("detects the target Agent in the workspace host's inventory", async () => {
    const { detectAgentSessionContinuationAgents } =
      await import('./launch-agent-session-continuation')

    await expect(detectAgentSessionContinuationAgents('wt-1')).resolves.toEqual(['claude', 'codex'])
    expect(ensureDetectedAgentsForWorktree).toHaveBeenCalledWith(store, 'wt-1')
  })

  it('stops before launch when the selected Agent is unavailable', async () => {
    ensureDetectedAgentsForWorktree.mockResolvedValue(['claude'])
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await expect(
      launchAgentSessionContinuation({
        agent: 'codex',
        prompt: 'continue',
        worktreeId: 'wt-1',
        launchSource: 'sidebar'
      })
    ).resolves.toBe(false)

    expect(launchAgentInNewTab).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Codex was not detected on this workspace host.')
  })

  it('distinguishes prompt delivery failure from terminal launch failure', async () => {
    launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-new' },
      promptDeliveryResult: Promise.resolve({ delivered: false, failureNotified: false })
    })
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await launchAgentSessionContinuation({
      agent: 'codex',
      prompt: 'continue',
      worktreeId: 'wt-1',
      launchSource: 'sidebar'
    })

    expect(launchAgentInNewTab).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'codex', promptDelivery: 'submit-after-ready' })
    )
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The new Codex session started, but its context could not be sent.',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Copy prompt' }) })
      )
    )
  })

  it('hedges instead of claiming success when the paste went out unconfirmed', async () => {
    // Regression (#22479): when the composer-ready signal never fires, so the paste
    // is written blind. Reporting that as a delivered handoff hid a prompt that never arrived.
    launchAgentInNewTab.mockImplementation(
      (args: {
        onPromptDelivered?: () => void
        onPromptDeliveryUnconfirmed?: () => void
      }): unknown => {
        args.onPromptDeliveryUnconfirmed?.()
        args.onPromptDelivered?.()
        return {
          surface: { kind: 'local-terminal', tabId: 'tab-new' },
          promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
        }
      }
    )
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await launchAgentSessionContinuation({
      agent: 'codex',
      prompt: 'continue the unfinished task',
      worktreeId: 'wt-1',
      launchSource: 'sidebar'
    })

    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledWith(
      'Quirky could not confirm Codex received the session context. Check the new session, and paste it yourself if its input is empty.',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Copy prompt' }) })
    )
    toast.warning.mock.calls[0][1].action.onClick()
    expect(writeClipboardText).toHaveBeenCalledWith('continue the unfinished task')
  })

  it('routes a Pi-Bolt pick through the chat launch, never a terminal', async () => {
    launchChatInNewTab.mockResolvedValue({
      kind: 'opened',
      tabId: 'tab-chat',
      launch: {
        surface: { kind: 'local-chat', tabId: 'tab-chat' },
        promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
      }
    })
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await expect(
      launchAgentSessionContinuation({
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID,
        prompt: 'continue the unfinished task',
        worktreeId: 'wt-1',
        groupId: 'group-1',
        launchSource: 'sidebar',
        launchOverrides: { model: 'pi-model' }
      })
    ).resolves.toBe(true)

    expect(launchChatInNewTab).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-1',
        engine: PI_BOLT_AGENT_ID,
        prompt: 'continue the unfinished task',
        promptDelivery: 'submit-after-ready',
        groupId: 'group-1',
        launchSource: 'sidebar',
        launchOverrides: { model: 'pi-model' }
      })
    )
    expect(launchAgentInNewTab).not.toHaveBeenCalled()
    expect(ensureDetectedAgentsForWorktree).not.toHaveBeenCalled()
  })

  it('surfaces a chat refusal for Pi-Bolt instead of falling back to a terminal', async () => {
    launchChatInNewTab.mockResolvedValue({ kind: 'refused', reason: 'chat-disabled' })
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await expect(
      launchAgentSessionContinuation({
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID,
        prompt: 'continue',
        worktreeId: 'wt-1',
        launchSource: 'sidebar'
      })
    ).resolves.toBe(false)

    expect(toast.error).toHaveBeenCalledWith('refused:chat-disabled')
    expect(launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('refuses a chat pick that does not name Pi-Bolt without launching anything', async () => {
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await expect(
      launchAgentSessionContinuation({
        agent: 'chat',
        engine: 'claude',
        prompt: 'continue',
        worktreeId: 'wt-1',
        launchSource: 'sidebar'
      })
    ).resolves.toBe(false)

    expect(launchChatInNewTab).not.toHaveBeenCalled()
    expect(launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('still reports a confirmed delivery as a success', async () => {
    launchAgentInNewTab.mockImplementation((args: { onPromptDelivered?: () => void }): unknown => {
      args.onPromptDelivered?.()
      return {
        surface: { kind: 'local-terminal', tabId: 'tab-new' },
        promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
      }
    })
    const { launchAgentSessionContinuation } = await import('./launch-agent-session-continuation')

    await launchAgentSessionContinuation({
      agent: 'codex',
      prompt: 'continue',
      worktreeId: 'wt-1',
      launchSource: 'sidebar'
    })

    expect(toast.success).toHaveBeenCalledWith('Session context sent to Codex in a new session.')
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

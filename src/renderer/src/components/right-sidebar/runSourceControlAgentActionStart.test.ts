import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  focusTerminalTabSurface: vi.fn(),
  launchAgentInNewTab: vi.fn(),
  launchChatInNewTab: vi.fn(),
  chatLaunchRefusalText: vi.fn(() => 'Chat cannot start here.'),
  onClose: vi.fn(),
  onLaunched: vi.fn(),
  onSaveAgentDefault: vi.fn(),
  onStart: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/lib/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: mocks.focusTerminalTabSurface
}))

vi.mock('@/lib/launch-agent-in-new-tab', () => ({
  launchAgentInNewTab: mocks.launchAgentInNewTab
}))

vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: mocks.launchChatInNewTab,
  chatLaunchRefusalText: mocks.chatLaunchRefusalText
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError }
}))

import { runSourceControlAgentActionStart } from './runSourceControlAgentActionStart'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

function buildArgs(
  overrides: Partial<Parameters<typeof runSourceControlAgentActionStart>[0]> = {}
): Parameters<typeof runSourceControlAgentActionStart>[0] {
  return {
    selectedAgent: 'codex',
    trimmedCommandInput: 'Fix the bug',
    agentArgs: '--model gpt-5',
    agentArgsApply: true,
    commandTemplate: '{basePrompt}',
    saveTargetValue: 'none',
    actionId: 'resolveComments',
    repoId: null,
    settings: null,
    repo: null,
    worktreeId: 'wt-1',
    groupId: 'group-1',
    promptDelivery: 'submit-after-ready',
    launchPlatform: 'linux',
    launchSource: 'source_control_recovery',
    onStart: undefined,
    onSaveAgentDefault: mocks.onSaveAgentDefault,
    onLaunched: mocks.onLaunched,
    onClose: mocks.onClose,
    ...overrides
  }
}

describe('runSourceControlAgentActionStart', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('waits for deferred prompt delivery before confirming a source-control launch', async () => {
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
    })

    await expect(runSourceControlAgentActionStart(buildArgs())).resolves.toBe(true)

    expect(mocks.focusTerminalTabSurface).toHaveBeenCalledWith('tab-1')
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(mocks.onClose).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('notifies onLaunchAccepted as soon as the agent tab is created, before prompt delivery', async () => {
    let resolveDelivery: (value: {
      delivered: boolean
      failureNotified: boolean
    }) => void = () => {}
    const promptDeliveryResult = new Promise<{ delivered: boolean; failureNotified: boolean }>(
      (resolve) => {
        resolveDelivery = resolve
      }
    )
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult
    })

    const launchPromise = runSourceControlAgentActionStart(
      buildArgs({ onLaunchAccepted, onLaunchAborted })
    )

    await vi.waitFor(() => {
      expect(onLaunchAccepted).toHaveBeenCalledTimes(1)
    })
    expect(mocks.onLaunched).not.toHaveBeenCalled()

    resolveDelivery({ delivered: true, failureNotified: false })
    await expect(launchPromise).resolves.toBe(true)
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(onLaunchAborted).not.toHaveBeenCalled()
  })

  // Why: onLaunchAccepted only parks launch-scoped state; firing it twice or on a dead
  // launch would leave a caller believing an agent is running.
  it('fires onLaunchAccepted exactly once and only when a tab was created', async () => {
    const onLaunchAccepted = vi.fn()
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
    })

    await expect(runSourceControlAgentActionStart(buildArgs({ onLaunchAccepted }))).resolves.toBe(
      true
    )
    expect(onLaunchAccepted).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()
    mocks.launchAgentInNewTab.mockReturnValue(null)

    await expect(runSourceControlAgentActionStart(buildArgs({ onLaunchAccepted }))).resolves.toBe(
      false
    )
    expect(onLaunchAccepted).not.toHaveBeenCalled()
  })

  // Why: irreversible host writes (fixing replies, thread resolves) hang off onLaunched, so a
  // launch whose prompt never landed must report the abort and never reach onLaunched.
  it('aborts an accepted launch when deferred prompt delivery fails', async () => {
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.resolve({ delivered: false, failureNotified: true })
    })

    await expect(
      runSourceControlAgentActionStart(buildArgs({ onLaunchAccepted, onLaunchAborted }))
    ).resolves.toBe(false)

    expect(onLaunchAccepted).toHaveBeenCalledTimes(1)
    expect(onLaunchAborted).toHaveBeenCalledTimes(1)
    expect(mocks.onLaunched).not.toHaveBeenCalled()
  })

  it('aborts an accepted launch when promptDeliveryResult rejects', async () => {
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    const originalConsole = console
    vi.stubGlobal('console', { ...originalConsole, error: vi.fn() })
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.reject(new Error('boom'))
    })

    try {
      await expect(
        runSourceControlAgentActionStart(buildArgs({ onLaunchAccepted, onLaunchAborted }))
      ).resolves.toBe(false)

      expect(onLaunchAccepted).toHaveBeenCalledTimes(1)
      expect(onLaunchAborted).toHaveBeenCalledTimes(1)
      expect(mocks.onLaunched).not.toHaveBeenCalled()
    } finally {
      vi.stubGlobal('console', originalConsole)
    }
  })

  it('does not report an abort when no tab was ever created', async () => {
    const onLaunchAborted = vi.fn()
    mocks.launchAgentInNewTab.mockReturnValue(null)

    await expect(runSourceControlAgentActionStart(buildArgs({ onLaunchAborted }))).resolves.toBe(
      false
    )

    expect(onLaunchAborted).not.toHaveBeenCalled()
  })

  it('keeps the source-control dialog open when deferred prompt delivery fails', async () => {
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.resolve({ delivered: false, failureNotified: false })
    })

    await expect(runSourceControlAgentActionStart(buildArgs())).resolves.toBe(false)

    expect(mocks.focusTerminalTabSurface).toHaveBeenCalledWith('tab-1')
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onClose).not.toHaveBeenCalled()
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('Could not start the selected agent.')
  })

  it('does not show a generic start failure when deferred delivery already notified the user', async () => {
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.resolve({ delivered: false, failureNotified: true })
    })

    await expect(runSourceControlAgentActionStart(buildArgs())).resolves.toBe(false)

    expect(mocks.focusTerminalTabSurface).toHaveBeenCalledWith('tab-1')
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onClose).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('logs and treats a rejected promptDeliveryResult as a launch failure', async () => {
    const error = new Error('boom')
    const originalConsole = console
    const consoleError = vi.fn()
    vi.stubGlobal('console', { ...originalConsole, error: consoleError })
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.reject(error)
    })

    try {
      await expect(runSourceControlAgentActionStart(buildArgs())).resolves.toBe(false)

      expect(mocks.focusTerminalTabSurface).toHaveBeenCalledWith('tab-1')
      expect(consoleError).toHaveBeenCalledWith('promptDeliveryResult rejected', error)
      expect(mocks.onLaunched).not.toHaveBeenCalled()
      expect(mocks.onClose).not.toHaveBeenCalled()
      expect(mocks.toastError).toHaveBeenCalledWith('Could not start the selected agent.')
    } finally {
      vi.stubGlobal('console', originalConsole)
    }
  })

  it('keeps non-deferred tab launches immediate', async () => {
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true
    })

    await expect(
      runSourceControlAgentActionStart(buildArgs({ promptDelivery: 'draft' }))
    ).resolves.toBe(true)

    expect(mocks.focusTerminalTabSurface).toHaveBeenCalledWith('tab-1')
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(mocks.onClose).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('keeps injected onStart successes immediate', async () => {
    const onStart = vi.fn().mockResolvedValue(true)

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({
          onStart,
          launchOptions: { model: 'gpt-5.3', optionValues: { effort: 'high' } },
          worktreeId: undefined,
          groupId: undefined
        })
      )
    ).resolves.toBe(true)

    expect(onStart).toHaveBeenCalledWith({
      agent: 'codex',
      commandInput: 'Fix the bug',
      agentArgs: '--model gpt-5',
      launchOptions: { model: 'gpt-5.3', optionValues: { effort: 'high' } }
    })
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(mocks.onClose).toHaveBeenCalledTimes(1)
  })

  // Why: the onStart branch never awaits a delivery result, so acceptance is terminal there.
  it('accepts an onStart launch and never aborts it', async () => {
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    const onStart = vi.fn().mockResolvedValue(true)

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({
          onStart,
          worktreeId: undefined,
          groupId: undefined,
          onLaunchAccepted,
          onLaunchAborted
        })
      )
    ).resolves.toBe(true)

    expect(onLaunchAccepted).toHaveBeenCalledTimes(1)
    expect(onLaunchAborted).not.toHaveBeenCalled()
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
  })

  it('reports neither callback when onStart declines the launch', async () => {
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    const onStart = vi.fn().mockResolvedValue(false)

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({
          onStart,
          worktreeId: undefined,
          groupId: undefined,
          onLaunchAccepted,
          onLaunchAborted
        })
      )
    ).resolves.toBe(false)

    expect(onLaunchAccepted).not.toHaveBeenCalled()
    expect(onLaunchAborted).not.toHaveBeenCalled()
  })

  // Why: a rejected recipe save after acceptance would otherwise strand the caller with
  // neither onLaunched nor onLaunchAborted, permanently disabling the action.
  it('completes the launch when saving the agent default rejects', async () => {
    const onLaunchAborted = vi.fn()
    const originalConsole = console
    const consoleError = vi.fn()
    vi.stubGlobal('console', { ...originalConsole, error: consoleError })
    mocks.onSaveAgentDefault.mockRejectedValue(new Error('settings not loaded'))
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' },
      startupPlan: {} as never,
      pasteDraftAfterLaunch: true,
      promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
    })

    try {
      await expect(
        runSourceControlAgentActionStart(buildArgs({ saveTargetValue: 'global', onLaunchAborted }))
      ).resolves.toBe(true)

      expect(mocks.onSaveAgentDefault).toHaveBeenCalledTimes(1)
      expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
      expect(mocks.onClose).toHaveBeenCalledTimes(1)
      expect(onLaunchAborted).not.toHaveBeenCalled()
    } finally {
      vi.stubGlobal('console', originalConsole)
    }
  })
})

describe('runSourceControlAgentActionStart CLI arguments applicability', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // Why: `undefined` is what reaches the global Agents arguments; an empty string would beat
  // that fallback and launch the agent with no arguments at all.
  it('omits the per-action arguments so a terminal launch resolves the global setting', async () => {
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' }
    })

    await expect(
      runSourceControlAgentActionStart(buildArgs({ agentArgsApply: false }))
    ).resolves.toBe(true)

    expect(mocks.launchAgentInNewTab).toHaveBeenCalledTimes(1)
    const launchCall = mocks.launchAgentInNewTab.mock.calls[0]?.[0]
    expect(launchCall).toHaveProperty('agentArgs', undefined)
  })

  it('omits them on the onStart branch too', async () => {
    const onStart = vi.fn().mockResolvedValue(true)

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({ agentArgsApply: false, onStart, worktreeId: undefined, groupId: undefined })
      )
    ).resolves.toBe(true)

    expect(onStart).toHaveBeenCalledWith({
      agent: 'codex',
      commandInput: 'Fix the bug',
      agentArgs: undefined,
      launchOptions: {}
    })
  })

  // Why: the field being absent must not rewrite a value the user saved for terminal launches.
  it('still saves the recipe with the arguments the user had stored', async () => {
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'local-terminal', tabId: 'tab-1' }
    })

    await runSourceControlAgentActionStart(
      buildArgs({ agentArgsApply: false, saveTargetValue: 'global' })
    )

    expect(mocks.onSaveAgentDefault).toHaveBeenCalledWith(
      expect.anything(),
      'resolveComments',
      expect.objectContaining({ agentArgs: '--model gpt-5' })
    )
  })
})

describe('runSourceControlAgentActionStart Pi-Bolt chat launch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // Why: Pi-Bolt has no terminal launch. A retained terminal pick (here stock
  // `pi`) must never be substituted for its canonical plugin id, and a
  // caller-provided terminal onStart must never receive the pick instead.
  it('launches Pi-Bolt through the chat route and saves no terminal recipe', async () => {
    const onStart = vi.fn().mockResolvedValue(true)
    const onLaunchAccepted = vi.fn()
    mocks.launchChatInNewTab.mockResolvedValue({
      kind: 'opened',
      tabId: 'chat-1',
      launch: {
        surface: { kind: 'local-chat', tabId: 'chat-1' },
        promptDeliveryResult: Promise.resolve({ delivered: true, failureNotified: false })
      }
    })

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({
          selectedPiBolt: true,
          selectedAgent: 'pi',
          agentArgs: '--model terminal-only',
          agentArgsApply: false,
          launchOptions: { model: 'bolt-1', optionValues: { effort: 'high' } },
          saveTargetValue: 'global',
          promptDelivery: 'draft',
          onStart,
          onLaunchAccepted
        })
      )
    ).resolves.toBe(true)

    expect(mocks.launchChatInNewTab).toHaveBeenCalledTimes(1)
    const call = mocks.launchChatInNewTab.mock.calls[0]?.[0]
    expect(call).toMatchObject({
      worktreeId: 'wt-1',
      engine: PI_BOLT_AGENT_ID,
      prompt: 'Fix the bug',
      groupId: 'group-1',
      promptDelivery: 'draft',
      launchSource: 'source_control_recovery',
      launchOverrides: { model: 'bolt-1', optionValues: { effort: 'high' } }
    })
    expect(call).not.toHaveProperty('agentArgs')
    expect(call.launchOverrides).not.toHaveProperty('agentArgs')
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
    expect(onStart).not.toHaveBeenCalled()
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
    expect(onLaunchAccepted).toHaveBeenCalledTimes(1)
    expect(mocks.onLaunched).toHaveBeenCalledTimes(1)
    expect(mocks.onClose).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  // Why: the chat route owns host availability and approval; a refusal is
  // reported as-is and must not fall back to any terminal launch.
  it('reports a chat refusal without a terminal fallback', async () => {
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    mocks.launchChatInNewTab.mockResolvedValue({
      kind: 'refused',
      reason: 'remote-execution-host'
    })

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({ selectedPiBolt: true, selectedAgent: null, onLaunchAccepted, onLaunchAborted })
      )
    ).resolves.toBe(false)

    expect(mocks.chatLaunchRefusalText).toHaveBeenCalledWith('remote-execution-host')
    expect(mocks.toastError).toHaveBeenCalledWith('Chat cannot start here.')
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
    expect(onLaunchAccepted).not.toHaveBeenCalled()
    expect(onLaunchAborted).not.toHaveBeenCalled()
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onClose).not.toHaveBeenCalled()
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
  })

  // Why: without an existing workspace there is nothing to open a chat in;
  // routing the pick through a terminal onStart would start the wrong agent.
  it('refuses a Pi-Bolt pick with no workspace instead of using onStart', async () => {
    const onStart = vi.fn().mockResolvedValue(true)

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({
          selectedPiBolt: true,
          selectedAgent: null,
          worktreeId: undefined,
          groupId: undefined,
          onStart
        })
      )
    ).resolves.toBe(false)

    expect(mocks.launchChatInNewTab).not.toHaveBeenCalled()
    expect(onStart).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('Could not start the selected agent.')
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onClose).not.toHaveBeenCalled()
  })

  // Why: host writes hang off onLaunched, so a chat that opened but never
  // received the prompt must abort its accepted state like a terminal launch.
  it('aborts a Pi-Bolt launch whose prompt delivery fails', async () => {
    const onLaunchAccepted = vi.fn()
    const onLaunchAborted = vi.fn()
    mocks.launchChatInNewTab.mockResolvedValue({
      kind: 'opened',
      tabId: 'chat-1',
      launch: {
        surface: { kind: 'local-chat', tabId: 'chat-1' },
        promptDeliveryResult: Promise.resolve({ delivered: false, failureNotified: false })
      }
    })

    await expect(
      runSourceControlAgentActionStart(
        buildArgs({
          selectedPiBolt: true,
          selectedAgent: null,
          saveTargetValue: 'global',
          onLaunchAccepted,
          onLaunchAborted
        })
      )
    ).resolves.toBe(false)

    expect(onLaunchAccepted).toHaveBeenCalledTimes(1)
    expect(onLaunchAborted).toHaveBeenCalledTimes(1)
    expect(mocks.onLaunched).not.toHaveBeenCalled()
    expect(mocks.onClose).not.toHaveBeenCalled()
    expect(mocks.onSaveAgentDefault).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('Could not start the selected agent.')
  })
})

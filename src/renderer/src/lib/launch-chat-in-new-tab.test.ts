import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'

type MockState = {
  settings: Partial<GlobalSettings>
  launchAgentInNewTab: ReturnType<typeof vi.fn>
  runnableEngines: ReturnType<typeof vi.fn<() => string[]>>
  loadDetected: ReturnType<typeof vi.fn>
  support: ReturnType<
    typeof vi.fn<() => { supported: true } | { supported: false; blocker: string }>
  >
  holdPicks: ReturnType<typeof vi.fn>
  dropPicks: ReturnType<typeof vi.fn>
  isWebClient: boolean
  launchPluginAgentChat: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  settings: {},
  launchAgentInNewTab: vi.fn(),
  runnableEngines: vi.fn<() => string[]>(),
  loadDetected: vi.fn(async () => ['claude', 'codex']),
  support: vi.fn<() => { supported: true } | { supported: false; blocker: string }>(),
  holdPicks: vi.fn(),
  dropPicks: vi.fn(),
  isWebClient: false,
  launchPluginAgentChat: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ settings: mocks.settings })
  }
}))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('@/lib/launch-agent-in-new-tab', () => ({ launchAgentInNewTab: mocks.launchAgentInNewTab }))
vi.mock('@/lib/plugin-agent-chat-launch', () => ({
  launchPluginAgentChat: mocks.launchPluginAgentChat
}))
vi.mock('@/lib/runnable-chat-engines', () => ({ listRunnableChatEngines: mocks.runnableEngines }))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  loadDetectedAgentsForWorktree: mocks.loadDetected
}))
vi.mock('@/lib/agent-launch-route-input', () => ({
  buildAgentLaunchRouteInput: (_state: unknown, args: unknown) => args,
  workspaceKindForWorktreeId: () => 'git-worktree'
}))
vi.mock('@/lib/agent-launch-routing', () => ({ structuredAgentLaunchSupport: mocks.support }))
vi.mock('@/lib/structured-agent-session-launch-registry-request-picks', () => ({
  holdStructuredLaunchPicksForRequest: mocks.holdPicks,
  dropStructuredLaunchPicksForRequest: mocks.dropPicks
}))
vi.mock('@/lib/web-client-location', () => ({ isWebClientLocation: () => mocks.isWebClient }))
vi.mock('@/components/native-chat/use-native-chat-composer-reveal-focus', () => ({
  captureNativeChatComposerFocusIntent: () => ({ request: vi.fn(), cancel: vi.fn() })
}))

import { launchChatInNewTab, openChatTab } from './launch-chat-in-new-tab'

const LOCAL_CHAT = { surface: { kind: 'local-chat', tabId: 'chat-tab' } }

function launchedRequestId(): string {
  return mocks.launchAgentInNewTab.mock.calls[0][0].requestId
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settings = {}
  mocks.isWebClient = false
  mocks.runnableEngines.mockReturnValue(['claude', 'codex'])
  mocks.support.mockReturnValue({ supported: true })
  mocks.launchAgentInNewTab.mockReturnValue(LOCAL_CHAT)
})

describe('launchChatInNewTab', () => {
  it('opens a draft chat on the engine New chats start on, as an explicit chat request', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex' } }

    const result = await launchChatInNewTab({ worktreeId: 'wt-1', groupId: 'group-1' })

    expect(result).toMatchObject({ kind: 'opened', tabId: 'chat-tab' })
    expect(mocks.launchAgentInNewTab).toHaveBeenCalledOnce()
    expect(mocks.launchAgentInNewTab.mock.calls[0][0]).toMatchObject({
      agent: 'codex',
      worktreeId: 'wt-1',
      groupId: 'group-1',
      requestedSurface: 'chat',
      draft: true
    })
  })

  it('starts on the first runnable engine when nothing is saved', async () => {
    await launchChatInNewTab({ worktreeId: 'wt-1' })

    expect(mocks.launchAgentInNewTab.mock.calls[0][0]).toMatchObject({ agent: 'claude' })
  })

  it('takes an explicit engine as given', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex' } }

    await launchChatInNewTab({ worktreeId: 'wt-1', engine: 'claude' })

    expect(mocks.launchAgentInNewTab.mock.calls[0][0]).toMatchObject({ agent: 'claude' })
    expect(mocks.loadDetected).not.toHaveBeenCalled()
  })

  it('holds the saved model when an explicit engine is the one New chats start on', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }

    await launchChatInNewTab({ worktreeId: 'wt-1', engine: 'codex' })

    expect(mocks.holdPicks).toHaveBeenCalledWith(launchedRequestId(), { model: 'gpt-5.6-sol' })
  })

  it('holds no saved model on an explicit engine other than the saved one', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }

    await launchChatInNewTab({ worktreeId: 'wt-1', engine: 'claude' })

    expect(mocks.holdPicks).not.toHaveBeenCalled()
  })

  it('lets an explicit model win over the saved one', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }

    await launchChatInNewTab({ worktreeId: 'wt-1', engine: 'codex', model: 'other-model' })

    expect(mocks.holdPicks).toHaveBeenCalledWith(launchedRequestId(), { model: 'other-model' })
  })

  it('seeds the model New chats start on as a held pick on the opened chat', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }

    await launchChatInNewTab({ worktreeId: 'wt-1' })

    expect(mocks.holdPicks).toHaveBeenCalledWith(launchedRequestId(), { model: 'gpt-5.6-sol' })
  })

  it('holds the saved model for a prompt-bearing chat whose tab waits on its host', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'host-published' },
      structuredSettlement: new Promise(() => undefined)
    })

    await launchChatInNewTab({ worktreeId: 'wt-1', prompt: 'review the diff' })

    expect(mocks.holdPicks).toHaveBeenCalledWith(launchedRequestId(), { model: 'gpt-5.6-sol' })
    expect(mocks.dropPicks).not.toHaveBeenCalled()
  })

  it('forgets the held model once the host settles the launch without taking it', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }
    mocks.launchAgentInNewTab.mockReturnValue({
      surface: { kind: 'host-published' },
      structuredSettlement: Promise.resolve({ kind: 'declined' })
    })

    await launchChatInNewTab({ worktreeId: 'wt-1', prompt: 'review the diff' })
    await Promise.resolve()

    expect(mocks.dropPicks).toHaveBeenCalledWith(launchedRequestId())
  })

  it('forgets the held model when the launch opens nothing', async () => {
    mocks.settings = { newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }
    mocks.launchAgentInNewTab.mockReturnValue(null)

    await launchChatInNewTab({ worktreeId: 'wt-1', prompt: 'review the diff' })

    expect(mocks.dropPicks).toHaveBeenCalledWith(launchedRequestId())
  })

  it('opens a chat that says so when no engine can run one here', async () => {
    mocks.runnableEngines.mockReturnValue([])

    const result = await launchChatInNewTab({ worktreeId: 'wt-1' })

    expect(result.kind).toBe('opened')
    expect(mocks.launchAgentInNewTab.mock.calls[0][0]).toMatchObject({
      requestedSurface: 'chat',
      draft: true
    })
    expect(mocks.holdPicks).not.toHaveBeenCalled()
  })

  it('starts a chat that carries a prompt now, rather than holding it as a draft', async () => {
    await launchChatInNewTab({ worktreeId: 'wt-1', prompt: 'review the diff' })

    const args = mocks.launchAgentInNewTab.mock.calls[0][0]
    expect(args).toMatchObject({ prompt: 'review the diff', requestedSurface: 'chat' })
    expect(args).not.toHaveProperty('draft')
  })

  it.each([
    ['an SSH workspace', 'remote-execution-host'],
    ['a host that runs no chats', 'runtime-capability'],
    ['a project runtime that cannot', 'project-runtime']
  ])('refuses, and opens nothing, for %s', async (_label, blocker) => {
    mocks.support.mockReturnValue({ supported: false, blocker })

    await expect(launchChatInNewTab({ worktreeId: 'wt-1' })).resolves.toEqual({
      kind: 'refused',
      reason: blocker
    })
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it.each(['runtime-capability-unknown', 'agent-without-structured-session'])(
    'leaves a host that has not answered (%s) to its own admission',
    async (blocker) => {
      mocks.support.mockReturnValue({ supported: false, blocker })

      await expect(launchChatInNewTab({ worktreeId: 'wt-1' })).resolves.toMatchObject({
        kind: 'opened'
      })
    }
  )

  it('refuses with chat-disabled before reading the host or any other refusal', async () => {
    mocks.settings = { chatPluginEnabled: false }
    mocks.isWebClient = true
    mocks.support.mockReturnValue({ supported: false, blocker: 'remote-execution-host' })
    const focusIntent = { request: vi.fn(), cancel: vi.fn() }

    await expect(launchChatInNewTab({ worktreeId: 'wt-1', focusIntent })).resolves.toEqual({
      kind: 'refused',
      reason: 'chat-disabled'
    })
    expect(mocks.loadDetected).not.toHaveBeenCalled()
    expect(mocks.runnableEngines).not.toHaveBeenCalled()
    expect(mocks.support).not.toHaveBeenCalled()
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
    expect(focusIntent.cancel).toHaveBeenCalledOnce()
  })

  it('opens a chat when the Chat setting is absent or on', async () => {
    mocks.settings = { chatPluginEnabled: true }

    await expect(launchChatInNewTab({ worktreeId: 'wt-1' })).resolves.toMatchObject({
      kind: 'opened'
    })
  })

  it('refuses in the browser client', async () => {
    mocks.isWebClient = true

    await expect(launchChatInNewTab({ worktreeId: 'wt-1' })).resolves.toEqual({
      kind: 'refused',
      reason: 'client-capability'
    })
  })

  it('refuses when no launch command can be built', async () => {
    mocks.launchAgentInNewTab.mockReturnValue(null)

    await expect(launchChatInNewTab({ worktreeId: 'wt-1' })).resolves.toMatchObject({
      kind: 'refused'
    })
  })
})

describe('openChatTab', () => {
  it('reports no tab while the chat waits on its host', () => {
    mocks.launchAgentInNewTab.mockReturnValue({ surface: { kind: 'host-published' } })

    expect(openChatTab({ worktreeId: 'wt-1' }, { engine: 'claude' })).toMatchObject({
      kind: 'opened',
      tabId: null
    })
  })
})

describe("a chat on a plugin's agent", () => {
  it('refuses an unavailable Pi-Bolt shortcut without starting a different agent', async () => {
    const result = await launchChatInNewTab({ worktreeId: 'wt-1', engine: PI_BOLT_AGENT_ID })
    expect(result.kind).toBe('refused')
    expect(mocks.launchPluginAgentChat).not.toHaveBeenCalled()
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('delivers the chosen Pi-Bolt model and effort to the structured launcher', async () => {
    mocks.runnableEngines.mockReturnValue([PI_BOLT_AGENT_ID])
    mocks.launchPluginAgentChat.mockReturnValue(LOCAL_CHAT)
    await launchChatInNewTab({
      worktreeId: 'wt-1',
      engine: PI_BOLT_AGENT_ID,
      launchOverrides: { model: 'first', optionValues: { effort: 'high' } }
    })
    expect(mocks.holdPicks).toHaveBeenLastCalledWith(
      mocks.launchPluginAgentChat.mock.calls[0][0].requestId,
      { model: 'first', effort: 'high' }
    )
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
  })

  it('launches that agent as a chat only, never as Claude', async () => {
    mocks.launchPluginAgentChat.mockReturnValue(LOCAL_CHAT)

    const result = await launchChatInNewTab({
      worktreeId: 'wt-1',
      engine: 'pi-bolt-p0123456789'
    })

    expect(result).toMatchObject({ kind: 'opened', tabId: 'chat-tab' })
    expect(mocks.launchAgentInNewTab).not.toHaveBeenCalled()
    expect(mocks.launchPluginAgentChat.mock.calls[0][0]).toMatchObject({
      agent: 'pi-bolt-p0123456789',
      draft: true
    })
  })
})

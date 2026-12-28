import { describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../../src/shared/agent-launch-picker-defaults'
import type { MobileNewTabOption } from './mobile-new-tab-agent-options'
import { NEW_CHAT_HOST_UPDATE_MESSAGE } from './mobile-new-chat-launch'
import { useMobileSessionPanelRouteActions } from './use-mobile-session-panel-route-actions'

vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))

const CHAT_HOST = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
]
const OPTIONS: MobileNewTabOption[] = [
  {
    kind: 'chat',
    label: 'Chat',
    engines: ['claude', 'codex'],
    engine: 'claude',
    model: 'opus'
  },
  { kind: 'agent', agent: 'claude', label: 'Claude' },
  { kind: 'agent', agent: 'codex', label: 'Codex' }
]

async function mountMenu(hostCapabilities: string[], options: MobileNewTabOption[] = OPTIONS) {
  const scope = {
    worktreeName: 'wt',
    worktreeId: 'wt-1',
    client: null,
    hostCapabilities,
    createTabAgentLoadState: 'loaded' as const,
    createTabAgentOptions: options,
    pendingDiffNotesDelivery: null,
    setShowCreateTabDrawer: vi.fn(),
    setNewChatComposerStart: vi.fn(),
    setTerminalLaunchDraft: vi.fn(),
    setSessionContentRowWidth: vi.fn(),
    handleCreateTerminal: vi.fn(async () => undefined)
  }
  const hook = await mountHookAsync(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these scope members on the paths under test.
    () => useMobileSessionPanelRouteActions(scope as never),
    undefined
  )
  return { scope, actions: () => hook.current.createTabAgentActions }
}

describe('the New tab menu on an updated phone', () => {
  it('puts Chat first with the engine and model it starts on, then the agents', async () => {
    const { actions } = await mountMenu(CHAT_HOST)

    expect(actions().map((action) => action.label)).toEqual(['Chat', 'Claude', 'Codex'])
    expect(actions()[0]).toMatchObject({ hint: 'Claude · opus', disabled: false })
  })

  it('opens the composer from Chat without starting anything', async () => {
    const { scope, actions } = await mountMenu(CHAT_HOST)

    actions()[0]!.onPress()

    expect(scope.setNewChatComposerStart).toHaveBeenCalledWith(OPTIONS[0])
    expect(scope.handleCreateTerminal).not.toHaveBeenCalled()
  })

  it('starts an ordinary terminal and shows the update caption on an older host', async () => {
    const { scope, actions } = await mountMenu(CHAT_HOST)
    expect(actions()[1]).toMatchObject({ hint: 'Update Quirky on this host to pick models' })

    actions()[1]!.onPress()

    expect(scope.handleCreateTerminal).toHaveBeenCalledExactlyOnceWith('claude', undefined)
    expect(scope.setNewChatComposerStart).not.toHaveBeenCalled()
  })

  it('opens the selected terminal agent’s launch options instead of starting it', async () => {
    const { scope, actions } = await mountMenu([
      ...CHAT_HOST,
      AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY
    ])
    actions()[1]!.onPress()
    expect(scope.setTerminalLaunchDraft).toHaveBeenCalledWith({
      client: null,
      worktreeId: 'wt-1',
      option: OPTIONS[1]
    })
    expect(scope.handleCreateTerminal).not.toHaveBeenCalled()
  })

  it('keeps one-tap terminal launch for an SSH workspace on an updated host', async () => {
    const { scope, actions } = await mountMenu(
      [...CHAT_HOST, AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY],
      [{ kind: 'agent', agent: 'claude', label: 'Claude', ssh: true }]
    )

    actions()[0]!.onPress()
    expect(scope.handleCreateTerminal).toHaveBeenCalledExactlyOnceWith('claude', undefined)
    expect(scope.setTerminalLaunchDraft).not.toHaveBeenCalled()
  })

  it('opens a preferred Chat instead of the terminal picker for a capable engine', async () => {
    const { scope, actions } = await mountMenu(
      [...CHAT_HOST, AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY],
      OPTIONS.map((option) =>
        option.kind === 'chat' ? { ...option, opensByDefault: true as const } : option
      )
    )

    actions()[1]!.onPress()
    expect(scope.handleCreateTerminal).toHaveBeenCalledExactlyOnceWith('claude', {
      chat: { prompt: '' }
    })
    expect(scope.setTerminalLaunchDraft).not.toHaveBeenCalled()
  })

  it('disables Chat with the reason on a host that cannot start one', async () => {
    const { actions } = await mountMenu([AGENT_LAUNCH_RUNTIME_CAPABILITY])

    expect(actions()[0]).toMatchObject({ disabled: true, hint: NEW_CHAT_HOST_UPDATE_MESSAGE })
  })

  it('starts a blank Pi-Bolt chat directly from its tile, whatever the toggle', async () => {
    const { scope, actions } = await mountMenu(CHAT_HOST, [
      OPTIONS[0]!,
      {
        kind: 'pi-bolt',
        label: 'Pi-Bolt',
        agent: 'pi-bolt-p6bbc767439',
        model: 'opus',
        effort: 'high',
        sessionOptions: { model: 'opus', effort: 'high' }
      },
      { kind: 'agent', agent: 'claude', label: 'Claude' }
    ])
    expect(actions().map((action) => action.label)).toEqual(['Chat', 'Pi-Bolt', 'Claude'])
    expect(actions()[1]).toMatchObject({ hint: 'Pi-Bolt · opus', disabled: false })
    actions()[1]!.onPress()
    expect(scope.handleCreateTerminal).toHaveBeenCalledExactlyOnceWith('pi-bolt-p6bbc767439', {
      chat: { prompt: '', sessionOptions: { model: 'opus', effort: 'high' } }
    })
    expect(scope.setNewChatComposerStart).not.toHaveBeenCalled()
  })

  it('disables the Pi-Bolt tile with the reason on a host that cannot start a chat', async () => {
    const { actions } = await mountMenu(
      [AGENT_LAUNCH_RUNTIME_CAPABILITY],
      [
        {
          kind: 'pi-bolt',
          label: 'Pi-Bolt',
          agent: 'pi-bolt-p6bbc767439'
        }
      ]
    )
    expect(actions()[0]).toMatchObject({
      label: 'Pi-Bolt',
      disabled: true,
      hint: NEW_CHAT_HOST_UPDATE_MESSAGE
    })
  })

  it('keeps Chat and says no agents are enabled when only Chat is offered', async () => {
    const { actions } = await mountMenu(CHAT_HOST, [OPTIONS[0]!])

    expect(actions().map((action) => action.label)).toEqual(['Chat', 'No Enabled Agents'])
  })
})

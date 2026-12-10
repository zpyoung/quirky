import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../../src/shared/agent-launch-picker-defaults'
import type { MobileNewTabOption } from './mobile-new-tab-agent-options'
import { NEW_CHAT_HOST_UPDATE_MESSAGE } from './mobile-new-chat-launch'
import { useMobileSessionPanelRouteActions } from './use-mobile-session-panel-route-actions'

vi.mock('lucide-react-native', () => ({ Bot: 'Bot', MessageSquare: 'MessageSquare' }))
vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn().mockResolvedValue(null) }
}))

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

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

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
  const latest: { current: ReturnType<typeof useMobileSessionPanelRouteActions> | null } = {
    current: null
  }
  function Harness(): null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these scope members on the paths under test.
    latest.current = useMobileSessionPanelRouteActions(scope as never)
    return null
  }
  await act(async () => {
    renderer = create(createElement(Harness))
  })
  return { scope, actions: () => latest.current!.createTabAgentActions }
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

  it('keeps Chat and says no agents are enabled when only Chat is offered', async () => {
    const { actions } = await mountMenu(CHAT_HOST, [OPTIONS[0]!])

    expect(actions().map((action) => action.label)).toEqual(['Chat', 'No Enabled Agents'])
  })
})

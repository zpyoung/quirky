import { useAppStore } from '@/store'
import { closeChatUnavailableDialog } from '@/components/chat-plugin/chat-unavailable-dialog-store'
import { forgetHostModelCatalogSnapshots } from '@/runtime/host-model-catalog-snapshots'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../src/shared/constants'
import type { TerminalTab } from '../../../src/shared/terminal-tab-types'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import {
  launchCatalog,
  rpcSuccess,
  sampleRuntimeStatus,
  seedAgentBridge,
  seedAgentSettings,
  seedAgentStore
} from './agent-data'

export type FloatingLaunchScenario =
  | 'agent'
  | 'picker-only'
  | 'chat-disabled'
  | 'recipe'
  | 'recipe-disabled'
  | 'workspace'

const agents: TuiAgent[] = ['codex', 'claude']
const workspaceId = FLOATING_TERMINAL_WORKTREE_ID

export function floatingLaunchTabs(): readonly TerminalTab[] {
  return useAppStore.getState().tabsByWorktree[workspaceId] ?? []
}

export function seedFloatingLaunch(scenario: FloatingLaunchScenario): () => void {
  const restoreSettings = seedAgentSettings({
    defaultTuiAgent: scenario === 'picker-only' ? 'blank' : 'codex',
    defaultAgentOpensChat: scenario === 'chat-disabled',
    chatPluginEnabled: scenario !== 'chat-disabled',
    disabledTuiAgents: []
  })
  const state = useAppStore.getState()
  const restoreDetection = seedAgentStore({
    detectedAgentIds: agents,
    localDetectedAgentIdsByContext: { ...state.localDetectedAgentIdsByContext, host: agents },
    ensureDetectedAgents: async () => agents,
    refreshDetectedAgents: async () => agents
  })
  const restoreTabs = seedAgentStore({
    tabsByWorktree: { ...state.tabsByWorktree, [workspaceId]: [] },
    activeTabIdByWorktree: { ...state.activeTabIdByWorktree, [workspaceId]: null },
    tabBarOrderByWorktree: { ...state.tabBarOrderByWorktree, [workspaceId]: [] },
    // Capture only tab admission: no terminal pane is mounted and no PTY can start.
    createTab: (worktreeId, _groupId, _shell, options) => {
      if (worktreeId !== workspaceId) {
        throw new Error(`Unexpected workspace in floating launch: ${worktreeId}`)
      }
      const previous = floatingLaunchTabs()
      const tab: TerminalTab = {
        id: `storybook-floating-agent-${previous.length + 1}`,
        worktreeId,
        ptyId: null,
        title: `Terminal ${previous.length + 1}`,
        customTitle: null,
        color: null,
        sortOrder: previous.length,
        createdAt: Date.UTC(2026, 11, 28, 16),
        launchAgent: options?.launchAgent
      }
      useAppStore.setState(({ tabsByWorktree }) => ({
        tabsByWorktree: { ...tabsByWorktree, [workspaceId]: [...previous, tab] }
      }))
      return tab
    }
  })
  const restoreBridge = seedAgentBridge({
    runtime: {
      call: async ({ method }) => {
        if (method !== 'agentSession.modelCatalog') {
          throw new Error(`Unexpected floating launch request: ${method}`)
        }
        return rpcSuccess(launchCatalog)
      },
      getStatus: async () => sampleRuntimeStatus
    }
  })
  return () => {
    closeChatUnavailableDialog()
    forgetHostModelCatalogSnapshots({ kind: 'local' }, agents)
    restoreBridge()
    restoreTabs()
    restoreDetection()
    restoreSettings()
  }
}

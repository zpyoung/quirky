import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { layoutApplyTestTransport } from '@/runtime/layout-apply-test-transport.test-fixture'
import { executeWorktreeCreation } from './worktree-creation-flow-execute'
import { launchStructuredWorktreeSession } from './worktree-creation-structured-session'
import {
  makeCreatedAgentWorktree,
  seedEmptyActivatableWorktree
} from './worktree-activation-created-agent.test-fixture'
import { registerWorktreeActivationReset } from './worktree-activation.test-fixture'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

vi.mock('./worktree-creation-structured-session', () => ({
  launchStructuredWorktreeSession: vi.fn(async (args) => ({
    accepted: true,
    cancelled: false,
    visibilityUnknown: false,
    activation: args.activation,
    primaryTabId: args.primaryTabId
  }))
}))
vi.mock('./worktree-creation-completion', () => ({ completeWorktreeCreation: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) =>
  (
    await import('@/runtime/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)

const initialState = useAppStore.getState()
registerWorktreeActivationReset()
afterEach(() => {
  layoutApplyTestTransport.reset()
  vi.restoreAllMocks()
  useAppStore.setState(initialState, true)
})

describe('native chat creation completed in the background', () => {
  it.each(['claude', 'codex'] as const)(
    'runs setup once without an idle shell or focus change for %s',
    async (agent) => {
      const worktree = makeCreatedAgentWorktree()
      seedEmptyActivatableWorktree(worktree)
      const request: WorktreeCreationRequest = {
        repoId: worktree.repoId,
        name: 'feature',
        setupDecision: 'run',
        agent,
        agentLaunchRoute: 'structured-native-chat',
        pendingFirstAgentMessageRename: false,
        note: '',
        startupPlan: null,
        quickPrompt: '',
        quickTelemetry: null
      }
      const setup = { runnerScriptPath: '/tmp/setup-runner.sh', envVars: {} }
      useAppStore.setState({
        activeView: 'tasks',
        activeWorktreeId: 'previous-worktree',
        activeTabId: 'previous-tab',
        createWorktree: vi.fn().mockResolvedValue({ worktree, setup }),
        pendingWorktreeCreations: {
          'creation-1': {
            creationId: 'creation-1',
            phase: 'fetching',
            status: 'creating',
            startedAt: 1,
            indeterminate: false,
            loaderVisible: true,
            request
          }
        }
      })

      await executeWorktreeCreation('creation-1', request)

      const createArgs = vi.mocked(useAppStore.getState().createWorktree).mock.calls[0]
      expect(createArgs[9]).toBe(agent)
      expect(createArgs[15]).toBeUndefined()
      expect(createArgs[21]).not.toHaveProperty('startupDraft')
      const state = useAppStore.getState()
      const tabs = state.tabsByWorktree[worktree.id]
      expect(tabs).toHaveLength(1)
      expect(layoutApplyTestTransport.sentOfType('createTerminalTab')).toEqual([
        expect.objectContaining({ workspace: worktree.id, tabId: tabs[0].id })
      ])
      expect(layoutApplyTestTransport.sentOfType('renameTab')).toEqual([
        expect.objectContaining({ tabId: tabs[0].id, kind: 'custom', title: 'Setup' })
      ])
      expect(state.pendingStartupByTabId[tabs[0].id]).toMatchObject({
        command: 'bash /tmp/setup-runner.sh'
      })
      expect(state.activeView).toBe('tasks')
      expect(state.activeWorktreeId).toBe('previous-worktree')
      expect(state.activeTabId).toBe('previous-tab')
      expect(launchStructuredWorktreeSession).toHaveBeenCalledWith(
        expect.objectContaining({ primaryTabId: null, shouldActivateOnCompletion: false })
      )
    }
  )
})

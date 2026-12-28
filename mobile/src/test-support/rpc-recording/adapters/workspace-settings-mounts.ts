import type { MountAdapter } from '../recording-scenario'
import { hookMount, performHookAction } from '../hook-mount'
import { observableModel, projectObservable } from '../observable-model'
import { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'

export function workspaceSettingsMounts(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  // The second registration resolves setup so createWorkspace reaches `worktree.create`.
  function taskWorkspaceAdapter(setupResolution: {
    kind: string
    command?: string
    source?: string
    decision?: string
  }): MountAdapter {
    return (context) => {
      const useCreate = modules.load<
        typeof import('../../../tasks/use-mobile-tasks-workspace-create-actions')
      >(
        'mobile/src/tasks/use-mobile-tasks-workspace-create-actions.tsx'
      ).useMobileTasksWorkspaceCreateActions
      const model = observableModel(context, {
        client: context.client,
        hostId: 'host-1',
        tasksSupported: true,
        taskStateHydrated: true,
        runtimeTaskSettings: { disabledTuiAgents: ['claude'] },
        trustedQuirkyHooks: {},
        workspaceDetectedAgentIds: new Set(['codex']),
        workspacePiBolt: null,
        workspaceLastAutoName: '',
        ensureWorkspaceSshReady: async () => {},
        getWorkspaceTargetRepo: () => ({
          id: 'repo-1',
          displayName: 'Repo',
          connectionId: 'ssh-1'
        }),
        resolveCreateSetupDecision: async () => setupResolution,
        router: { push: (value: unknown) => context.effect('navigation', value) }
      })
      let actions: ReturnType<typeof useCreate>
      const hook = hookMount(() => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder supplies only the members the hook reads.
        actions = useCreate(model as unknown as Parameters<typeof useCreate>[0])
      })
      return {
        action: actionTable('task workspace action', {
          mount: hook.mount,
          submit: (args) =>
            actions.createWorkspace(
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario supplies the action item as JSON, not as a typed model.
              (args.item ?? {
                key: 'linear:1',
                provider: 'linear',
                source: { id: 'issue-1' }
              }) as Parameters<typeof actions.createWorkspace>[0],
              undefined,
              undefined,
              'claude'
            )
        }),
        state: () =>
          projectObservable({
            settings: model.runtimeTaskSettings,
            error: model.error,
            creating: model.creatingKey
          }),
        dispose: hook.unmount
      }
    }
  }

  return {
    'settings.workspace-submit': (context) => {
      const useSubmit = modules.load<
        typeof import('../../../components/use-new-workspace-create-submit')
      >('mobile/src/components/use-new-workspace-create-submit.ts').useNewWorkspaceCreateSubmit
      const model = observableModel(context, {
        client: context.client,
        selectedRepo: { id: 'repo-1', displayName: 'Repo' },
        selectedAgent: { id: 'claude', label: 'Claude' },
        runtimeSettings: { disabledTuiAgents: ['claude'] },
        detectedAgentIds: new Set(['codex']),
        sshGate: { requiresConnection: false },
        composer: { name: 'recorded', createSelection: null, isNameAutoManaged: false },
        note: '',
        tags: [],
        retiredWorktreeNames: {},
        setupCommand: null,
        setupTrust: null,
        setupRunPolicy: 'never',
        setupDecisionChoice: null,
        runSetup: false,
        trustedQuirkyHooks: {},
        getWorktreeCreateCutoverSupport: async () => false,
        // An old host is the recorded baseline: `worktree.create`, not `agent.launch`.
        getAgentLaunchSupport: async () => false,
        transitionDrawer: (view: unknown) => context.effect('drawer', view),
        onCreated: (id: unknown, name: unknown) => context.effect('created', { id, name }),
        onClose: () => context.effect('close', null)
      })
      let state: ReturnType<typeof useSubmit>
      const hook = hookMount(() => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the model is partial by construction, so the assertion is what lets it mount. It also silences the compiler: when the hook gained a required getAgentLaunchSupport, nothing failed here and the scenario threw mid-submit instead. Add the member to the model above when this hook grows one.
        state = useSubmit(model as unknown as Parameters<typeof useSubmit>[0])
      })
      return {
        action: actionTable('submit action', {
          mount: hook.mount,
          submit: () => performHookAction(() => state.create())
        }),
        state: () =>
          projectObservable({
            creating: state?.creating,
            settings: model.runtimeSettings,
            error: model.error
          }),
        dispose: hook.unmount
      }
    },
    'settings.task-workspace': taskWorkspaceAdapter({
      kind: 'prompt',
      command: 'setup',
      source: 'repo'
    }),
    'settings.task-workspace-create': taskWorkspaceAdapter({
      kind: 'decision',
      decision: 'inherit'
    })
  }
}

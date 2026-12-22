import type { MountAdapter } from '../recording-scenario'
import { hookMount, performHookAction } from '../hook-mount'
import { projectObservable } from '../observable-model'
import type { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'
import { recordedOutcome } from '../recorded-sender'

const REPO = { id: 'repo-1', displayName: 'Repo' }

/** No repo list: that hook also reads native storage. */
export function newWorkspaceMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  // `connectionId` picks the arm the detection effect takes: an SSH repo detects remote agents,
  // a repo without a connection detects local ones.
  function executionTargetAdapter(connectionId: string | null): MountAdapter {
    return ({ client }) => {
      const useTarget = modules.load<
        typeof import('../../../components/use-new-workspace-execution-target')
      >(
        'mobile/src/components/use-new-workspace-execution-target.ts'
      ).useNewWorkspaceExecutionTarget
      let state: ReturnType<typeof useTarget>
      let visible = true
      const hook = hookMount(() => {
        state = useTarget({ client, connectionId, visible })
      })
      return {
        action: actionTable('execution target action', {
          mount: hook.mount,
          remount: hook.mount,
          unmount: hook.unmount,
          blur: () => {
            visible = false
            return hook.update()
          },
          connect: () => performHookAction(() => state.connect())
        }),
        state: () =>
          projectObservable({
            gate: state?.sshGate,
            detected: state?.detectedAgentIds
          }),
        dispose: hook.unmount
      }
    }
  }

  return {
    'components.execution-target': executionTargetAdapter('ssh-1'),
    'components.execution-target-local': executionTargetAdapter(null),
    'components.setup-script': ({ client }) => {
      const useSetup = modules.load<
        typeof import('../../../components/use-new-workspace-setup-script')
      >('mobile/src/components/use-new-workspace-setup-script.ts').useNewWorkspaceSetupScript
      let state: ReturnType<typeof useSetup>
      const hook = hookMount(() => {
        state = useSetup({
          client,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the repo's id.
          selectedRepo: REPO as Parameters<typeof useSetup>[0]['selectedRepo']
        })
      })
      return {
        action: actionTable('setup script action', {
          mount: hook.mount
        }),
        state: () =>
          projectObservable({
            command: state?.setupCommand,
            source: state?.setupSource,
            trust: state?.setupTrust,
            runPolicy: state?.setupRunPolicy,
            advanced: state?.showAdvanced,
            run: state?.runSetup
          }),
        dispose: hook.unmount
      }
    },
    'components.codex-reset-capability': ({ client }) => {
      const read = modules.load<typeof import('../../../components/codex-reset-credit-capability')>(
        'mobile/src/components/codex-reset-credit-capability.ts'
      ).readCodexResetCreditCapability
      return recordedOutcome('supported', 'unprobed', () => read(client))
    }
  }
}

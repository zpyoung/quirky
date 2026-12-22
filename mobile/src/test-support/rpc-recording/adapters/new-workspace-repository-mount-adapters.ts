import { hookScreenMount } from '../mounted-screen-tree'
import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import { actionTable } from '../action-table'

const HOST = 'host-1'

/** Screen mount for its crash boundary. */
export function newWorkspaceRepositoryMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'workspace.repositories': ({ client, effect }) => {
      const useRepositories = modules.load<
        typeof import('../../../components/use-new-workspace-repositories')
      >('mobile/src/components/use-new-workspace-repositories.ts').useNewWorkspaceRepositories
      let state: ReturnType<typeof useRepositories> | undefined
      let visible = true
      const screen = hookScreenMount(() => {
        state = useRepositories({ client, hostId: HOST, visible })
      }, effect)
      return {
        action: actionTable('repositories action', {
          mount: () => screen.mount(),
          remount: () => screen.mount(),
          unmount: () => screen.unmount(),
          blur: () => {
            visible = false
            return screen.update()
          },
          reset: () => {
            visible = true
            return screen.update()
          }
        }),
        state: () => {
          const repos = state?.repos
          return {
            // A reply partition can leave a non-array here, and that is the observation.
            repos: Array.isArray(repos) ? repos.map((repo) => repo?.id) : repos,
            selected: state?.selectedRepo?.id ?? null,
            loading: state?.loading ?? null,
            crash: screen.crash()
          }
        },
        dispose: screen.unmount
      }
    }
  }
}

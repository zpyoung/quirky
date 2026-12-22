import { hookScreenMount } from '../mounted-screen-tree'
import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import { actionTable } from '../action-table'

const REPO = 'repo-1'
const WORKTREE = `${REPO}::/work/feature`
const ROUTE_NAME_HINT = 'feature'

/** The session title and host catalog consumers of the client-event stream. */
export function clientEventStreamMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.live-worktree-name': ({ client, effect }) => {
      const useLiveWorktreeName = modules.load<
        typeof import('../../../session/use-live-worktree-name')
      >('mobile/src/session/use-live-worktree-name.ts').useLiveWorktreeName
      let value: ReturnType<typeof useLiveWorktreeName> | undefined
      const screen = hookScreenMount(() => {
        value = useLiveWorktreeName({
          client,
          // The screen reads this off the client it was handed, so the client is the source here too.
          connState: client.getState(),
          routeName: ROUTE_NAME_HINT,
          worktreeId: WORKTREE
        })
      }, effect)
      return {
        action: actionTable('live worktree name action', {
          mount: () => screen.mount(),
          remount: () => screen.mount(),
          unmount: () => screen.unmount()
        }),
        state: () => ({
          name: value?.name ?? null,
          resolution: value?.resolution ?? null,
          crash: screen.crash()
        }),
        dispose: screen.unmount
      }
    },
    'worktree.host-refresh': ({ client, effect }) => {
      const startHostWorktreeRefresh = modules.load<
        typeof import('../../../worktree/host-worktree-refresh')
      >('mobile/src/worktree/host-worktree-refresh.ts').startHostWorktreeRefresh
      const counts = { fetchWorktrees: 0, fetchRepoMetadata: 0 }
      let stop: (() => void) | null = null
      // Options as handed over (absent differs from empty); state only counts them.
      const fetching = (fetch: 'fetchWorktrees' | 'fetchRepoMetadata') => (options?: unknown) => {
        counts[fetch]++
        effect(fetch, { options })
        return Promise.resolve()
      }
      return {
        action: actionTable('host refresh action', {
          start: () => {
            stop = startHostWorktreeRefresh({
              client,
              fetchWorktrees: fetching('fetchWorktrees'),
              fetchRepoMetadata: fetching('fetchRepoMetadata'),
              // The view-settings family records its own reads.
              syncViewSettings: () => Promise.resolve(),
              // As the native substitutes stand AppState in: foregrounded, no transitions.
              appState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
            })
            return
          },
          stop: () => {
            stop?.()
            stop = null
            return
          }
        }),
        state: () => ({ ...counts, running: stop !== null }),
        dispose: () => {
          stop?.()
          stop = null
        }
      }
    }
  }
}

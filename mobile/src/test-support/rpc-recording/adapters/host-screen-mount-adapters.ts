import type { MountAdapter } from '../recording-scenario'
import { INITIAL_MOBILE_VIEW } from '../../../worktree/workspace-view-settings'
import { hookMount, performHookAction } from '../hook-mount'
import { observableModel, projectObservable } from '../observable-model'
import type { operationModuleLoader } from '../operation-module-loader'
import { actionTable } from '../action-table'

const HOST = 'host-1'

/** The host screen's shared view settings and the Home card's per-host stats read. */
export function hostScreenMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'host.view-settings': (context) => {
      const useViewSettings = modules.load<
        typeof import('../../../host-screen/use-host-view-settings')
      >('mobile/src/host-screen/use-host-view-settings.ts').useHostViewSettings
      const state = observableModel(context, {
        clientRef: { current: context.client },
        view: INITIAL_MOBILE_VIEW,
        viewRef: { current: INITIAL_MOBILE_VIEW }
      })
      let actions: ReturnType<typeof useViewSettings>
      const hook = hookMount(() => {
        actions = useViewSettings({
          client: context.client,
          connState: 'connected',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder supplies only the members the hook reads.
          state: state as unknown as Parameters<typeof useViewSettings>[0]['state']
        })
      })
      return {
        action: actionTable('view settings action', {
          mount: hook.mount,
          sync: () => actions.syncViewSettingsFromDesktop(),
          sort: () => performHookAction(() => actions.handleSortChange('name')),
          'hide-sleeping': () =>
            performHookAction(() => actions.setFilter('hideSleepingWorkspaces', true))
        }),
        state: () => projectObservable({ view: state.view }),
        dispose: hook.unmount
      }
    },
    'home.host-stats': (context) => {
      const fetchStats = modules.load(
        'mobile/src/home/mobile-home-host-requests.ts'
      ).fetchMobileHomeStats
      let stats: Record<string, unknown> = {}
      let disposed = false
      return {
        action(name) {
          if (name === 'unmount') {
            disposed = true
            return
          }
          return fetchStats(
            context.client,
            HOST,
            (update: (value: Record<string, unknown>) => Record<string, unknown>) => {
              stats = update(stats)
              context.effect('stats', stats)
            },
            () => disposed
          )
        },
        state: () => ({ ...stats }),
        dispose: () => {
          disposed = true
        }
      }
    }
  }
}

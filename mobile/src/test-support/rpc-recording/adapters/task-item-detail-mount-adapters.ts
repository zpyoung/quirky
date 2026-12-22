import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountModelHook } from '../model-hook-mount'
import { GITHUB_PR_ITEM, GITLAB_ISSUE_ITEM, LINEAR_ITEM } from '../task-item-fixtures'

/** One task item's provider details. */
export function taskItemDetailMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  function itemDetail(item: Record<string, unknown>) {
    // Loaded on mount: `task-mount-adapters.ts` mounts this hook too.
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-item-detail-loading')>(
            'use-mobile-tasks-item-detail-loading.tsx'
          ).useMobileTasksItemDetailLoading(model),
        fixture: {
          actionItem: item,
          detailRefreshSeq: 0,
          tasksSupported: true,
          detailLoading: false,
          detailError: '',
          detailPayload: null,
          items: [item]
        },
        actions: () => ({}),
        state: (model) => ({
          loading: model.detailLoading,
          error: model.detailError,
          payload: model.detailPayload,
          item: model.actionItem,
          items: model.items
        })
      })
  }
  return {
    'tasks.item-detail-github': itemDetail(GITHUB_PR_ITEM),
    'tasks.item-detail-gitlab': itemDetail(GITLAB_ISSUE_ITEM),
    // The Linear arm with its issue leg answered. The b3 seed refuses that leg, so its matrix
    // never reaches the comment leg's acceptance: the issue error is raised first either way.
    'tasks.item-detail-linear': itemDetail(LINEAR_ITEM)
  }
}

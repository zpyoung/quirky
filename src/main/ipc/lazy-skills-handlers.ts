import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export function registerLazySkillsHandlers(store: Store, runtime: QuirkyRuntimeService): void {
  registerLazyIpcHandleGroup(
    [
      'skills:discover',
      'skills:freshnessInventory',
      'skills:startUpdateRun',
      'skills:applyGuardedUpdates',
      'skills:cancelUpdateRun',
      'skills:acknowledgeUpdateRun',
      'skills:getUpdateRun'
    ],
    async (ipc) => {
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers(store, runtime, ipc)
    }
  )
  registerLazyIpcHandleGroup(['skills:previewDelete', 'skills:delete'], async (ipc) => {
    const { registerSkillDeleteIpcHandlers } = await import('./skill-delete/handlers')
    registerSkillDeleteIpcHandlers(store, runtime, ipc)
  })
}

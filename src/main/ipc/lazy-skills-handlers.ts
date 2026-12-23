import type { Store } from '../persistence'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export function registerLazySkillsHandlers(store: Store): void {
  registerLazyIpcHandleGroup(
    [
      'skills:freshnessInventory',
      'skills:startUpdateRun',
      'skills:applyGuardedUpdates',
      'skills:cancelUpdateRun',
      'skills:acknowledgeUpdateRun',
      'skills:getUpdateRun'
    ],
    async (ipc) => {
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers(store, ipc)
    }
  )
}

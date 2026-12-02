import type { WorktreePortBlock } from '../../../shared/worktree/port-block-types'
import { WorktreePortBlocks } from '../../ports/worktree-port-blocks'
import type { StoreRuntimeState } from './store-runtime-state'
import type { WriteSchedulingOperations } from './write-scheduling'
import { scheduleSave } from './write-scheduling'

type WorktreePortBlockRuntime = Pick<StoreRuntimeState, 'state'>

const worktreePortBlockPersistenceContext = Symbol('WorktreePortBlockPersistence')
type WorktreePortBlockPersistenceContext = { blocks: WorktreePortBlocks }

export class WorktreePortBlockPersistence {
  readonly [worktreePortBlockPersistenceContext]: WorktreePortBlockPersistenceContext

  constructor(runtime: WorktreePortBlockRuntime, scheduling: WriteSchedulingOperations) {
    this[worktreePortBlockPersistenceContext] = {
      blocks: new WorktreePortBlocks({
        blocks: () => (runtime.state.worktreePortBlocks ??= {}),
        changed: () => scheduleSave(scheduling)
      })
    }
  }

  getWorktreePortBlock(key: string): WorktreePortBlock | null {
    return this[worktreePortBlockPersistenceContext].blocks.get(key)
  }

  allocateWorktreePortBlock(key: string): WorktreePortBlock | null {
    return this[worktreePortBlockPersistenceContext].blocks.allocate(key)
  }

  releaseWorktreePortBlock(key: string): boolean {
    return this[worktreePortBlockPersistenceContext].blocks.release(key)
  }

  isWorktreePortRangeExhausted(): boolean {
    return this[worktreePortBlockPersistenceContext].blocks.isExhausted()
  }
}

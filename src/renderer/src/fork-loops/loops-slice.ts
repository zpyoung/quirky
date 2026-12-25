import type { StateCreator } from 'zustand'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import type { LoopDraftWindowTarget } from '../../../shared/plugins/loop-draft-window-target'
import type { AppState } from '../store/types'

/** What a plugin filled New loop in with. The person can change any of it before they start it. */
export type LoopSetupPrefill = Omit<LoopDraftWindowTarget, 'worktreeId'>
type LoopSetupTarget = { worktreeId?: string; groupId?: string; draft?: LoopSetupPrefill }
export type LoopSetupDialogState = LoopSetupTarget & { open: boolean }
export type LoopCloseConfirm = {
  loopId: string
  loopName?: string
  tabId: string
  /** The paired host running the loop; absent for this app. */
  environmentId?: string
  onDone: () => void
}

export type LoopsSlice = {
  loopsById: Record<string, LoopSnapshot>
  loopIdByPaneKey: Record<string, string>
  loopSetupDialog: LoopSetupDialogState
  loopCloseConfirm: LoopCloseConfirm | null
  hydrateLoops: () => Promise<void>
  applyLoopSnapshot: (snapshot: LoopSnapshot) => void
  openLoopSetup: (target: LoopSetupTarget) => void
  closeLoopSetup: () => void
  requestLoopCloseConfirm: (confirm: LoopCloseConfirm) => void
  /** Clears the pending confirmation and runs its `onDone` once; a second call is a no-op. */
  resolveLoopCloseConfirm: () => void
}

type LoopsState = Pick<LoopsSlice, 'loopsById' | 'loopIdByPaneKey'>

function paneKeyForLoop(
  loopIdByPaneKey: Record<string, string>,
  loopId: string
): string | undefined {
  return Object.keys(loopIdByPaneKey).find((paneKey) => loopIdByPaneKey[paneKey] === loopId)
}

function indexPaneKeys(loops: readonly LoopSnapshot[]): Record<string, string> {
  const loopIdByPaneKey: Record<string, string> = {}
  for (const loop of loops) {
    if (loop.tab) {
      loopIdByPaneKey[loop.tab.paneKey] = loop.id
    }
  }
  return loopIdByPaneKey
}

export function selectLoopForPaneKey(
  state: Pick<LoopsSlice, 'loopsById' | 'loopIdByPaneKey'>,
  paneKey: string
): LoopSnapshot | undefined {
  const loopId = state.loopIdByPaneKey[paneKey]
  return loopId ? state.loopsById[loopId] : undefined
}

const worktreeLoopsCache = new WeakMap<
  LoopsState['loopsById'],
  Map<string, readonly LoopSnapshot[]>
>()

/** Returns a referentially stable array until `loopsById` changes, so it is safe as a zustand selector. */
export function selectLoopsForWorktree(
  state: Pick<LoopsSlice, 'loopsById'>,
  worktreeId: string
): readonly LoopSnapshot[] {
  let byWorktree = worktreeLoopsCache.get(state.loopsById)
  if (!byWorktree) {
    byWorktree = new Map()
    worktreeLoopsCache.set(state.loopsById, byWorktree)
  }
  let loops = byWorktree.get(worktreeId)
  if (!loops) {
    loops = Object.values(state.loopsById).filter((loop) => loop.worktreeId === worktreeId)
    byWorktree.set(worktreeId, loops)
  }
  return loops
}

export const createLoopsSlice: StateCreator<AppState, [], [], LoopsSlice> = (set, get) => {
  const pendingHydrations = new Set<Set<string>>()
  return {
    loopsById: {},
    loopIdByPaneKey: {},
    loopSetupDialog: { open: false },
    loopCloseConfirm: null,
    hydrateLoops: async () => {
      const api = window.api?.loops
      if (!api || typeof api.list !== 'function') {
        return
      }
      const pushedDuringList = new Set<string>()
      pendingHydrations.add(pushedDuringList)
      try {
        const listed = await api.list()
        // a push that landed while list was in flight is newer than the list response
        const current = get().loopsById
        const loops = listed.map((loop) =>
          pushedDuringList.has(loop.id) && current[loop.id] ? current[loop.id] : loop
        )
        const listedIds = new Set(listed.map((loop) => loop.id))
        for (const id of pushedDuringList) {
          if (!listedIds.has(id) && current[id]) {
            loops.push(current[id])
          }
        }
        set({
          loopsById: Object.fromEntries(loops.map((loop) => [loop.id, loop])),
          loopIdByPaneKey: indexPaneKeys(loops)
        })
      } catch {
        // an older or unreachable runtime has no loops; the rail and glyph simply stay absent
      } finally {
        pendingHydrations.delete(pushedDuringList)
      }
    },
    applyLoopSnapshot: (snapshot) => {
      for (const pushed of pendingHydrations) {
        pushed.add(snapshot.id)
      }
      set((state) => {
        const loopIdByPaneKey = { ...state.loopIdByPaneKey }
        const previousPaneKey = paneKeyForLoop(loopIdByPaneKey, snapshot.id)
        if (previousPaneKey !== undefined) {
          delete loopIdByPaneKey[previousPaneKey]
        }
        if (snapshot.tab) {
          loopIdByPaneKey[snapshot.tab.paneKey] = snapshot.id
        }
        return {
          loopsById: { ...state.loopsById, [snapshot.id]: snapshot },
          loopIdByPaneKey
        }
      })
    },
    openLoopSetup: (target) => set({ loopSetupDialog: { ...target, open: true } }),
    closeLoopSetup: () => set({ loopSetupDialog: { open: false } }),
    requestLoopCloseConfirm: (confirm) => set({ loopCloseConfirm: confirm }),
    resolveLoopCloseConfirm: () => {
      const pending = get().loopCloseConfirm
      if (!pending) {
        return
      }
      set({ loopCloseConfirm: null })
      pending.onDone()
    }
  }
}

// What an open turn-changes tab holds while it lives: the picked changes, the patches read so far
// and the last revert. Kept outside the view so switching tabs loses none of it.

import { create } from 'zustand'
import {
  readStructuredAgentSessionTurnDiff,
  revertStructuredAgentSessionTurn,
  type StructuredAgentSessionTurnRevertReply
} from '@/runtime/structured-agent-session-v1-chat-client'
import { mapWithConcurrency } from '../../../../../shared/map-with-concurrency'
import type { TurnRevertTarget } from '../../../../../shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../../../shared/unified-patch-hunks'
import type { TurnChangesTabSource } from './open-turn-changes-tab'
import {
  isBinaryPatch,
  revertibleHunkIds,
  type TurnFilePatch,
  type TurnHunkSelection
} from './turn-changes-files'

export type TurnChangesTabView = {
  selected: TurnHunkSelection
  patches: Record<string, TurnFilePatch>
  loadingAll: boolean
  running: boolean
  outcome: { targets: TurnRevertTarget[]; reply: StructuredAgentSessionTurnRevertReply } | null
  /** Hunk ids and whole-file paths this tab saw reverted, ahead of the journal. */
  done: readonly string[]
}

export const EMPTY_TURN_CHANGES_TAB_VIEW: TurnChangesTabView = {
  selected: {},
  patches: {},
  loadingAll: false,
  running: false,
  outcome: null,
  done: []
}

type TurnChangesTabState = { views: Record<string, TurnChangesTabView> }

export const useTurnChangesTabStore = create<TurnChangesTabState>()(() => ({ views: {} }))

function viewOf(tabId: string): TurnChangesTabView {
  return useTurnChangesTabStore.getState().views[tabId] ?? EMPTY_TURN_CHANGES_TAB_VIEW
}

function update(tabId: string, change: (view: TurnChangesTabView) => TurnChangesTabView): void {
  useTurnChangesTabStore.setState(({ views }) => ({
    views: { ...views, [tabId]: change(views[tabId] ?? EMPTY_TURN_CHANGES_TAB_VIEW) }
  }))
}

/** A reply for a tab that closed in the meantime must not bring its state back. */
function updateOpen(tabId: string, change: (view: TurnChangesTabView) => TurnChangesTabView): void {
  if (useTurnChangesTabStore.getState().views[tabId]) {
    update(tabId, change)
  }
}

export function dropTurnChangesTab(tabId: string): void {
  useTurnChangesTabStore.setState(({ views }) => {
    const { [tabId]: _dropped, ...rest } = views
    return { views: rest }
  })
}

const reading = new Map<string, Promise<void>>()

async function readPatch(source: TurnChangesTabSource, path: string): Promise<TurnFilePatch> {
  const result = await readStructuredAgentSessionTurnDiff(
    source.target,
    source.sessionId,
    source.turnId,
    path
  )
  if (!result.ok) {
    return { state: 'unavailable', reason: result.reason }
  }
  return {
    state: 'ready',
    hunks: parseUnifiedPatchHunks(path, result.patch, { truncated: result.truncated }),
    truncated: result.truncated,
    binary: isBinaryPatch(result.patch)
  }
}

/** Reads one file's patch once; a failed read is read again. */
export function loadTurnFilePatch(
  tabId: string,
  source: TurnChangesTabSource,
  path: string
): Promise<void> {
  const patch = viewOf(tabId).patches[path]
  if (patch?.state === 'ready') {
    return Promise.resolve()
  }
  const key = JSON.stringify([tabId, path])
  const pending = reading.get(key)
  if (pending && patch?.state === 'loading') {
    return pending
  }
  const setPatch = (next: TurnFilePatch) => (view: TurnChangesTabView) => ({
    ...view,
    patches: { ...view.patches, [path]: next }
  })
  update(tabId, setPatch({ state: 'loading' }))
  const read = readPatch(source, path)
    .then((next) => updateOpen(tabId, setPatch(next)))
    .finally(() => reading.delete(key))
  reading.set(key, read)
  return read
}

export function toggleTurnHunk(tabId: string, path: string, hunkId: string, on: boolean): void {
  update(tabId, (view) => {
    const others = (view.selected[path] ?? []).filter((id) => id !== hunkId)
    return { ...view, selected: { ...view.selected, [path]: on ? [...others, hunkId] : others } }
  })
}

export function clearTurnSelection(tabId: string): void {
  update(tabId, (view) => ({ ...view, selected: {} }))
}

/** Picks every revertible change of the modified files, reading the patches it needs first. */
export async function selectAllTurnChanges(
  tabId: string,
  source: TurnChangesTabSource,
  modifiedPaths: readonly string[],
  reverted: ReadonlySet<string>
): Promise<void> {
  if (viewOf(tabId).loadingAll) {
    return
  }
  update(tabId, (view) => ({ ...view, loadingAll: true }))
  await mapWithConcurrency(modifiedPaths, 4, (path) => loadTurnFilePatch(tabId, source, path))
  updateOpen(tabId, (view) => ({
    ...view,
    loadingAll: false,
    selected: Object.fromEntries(
      modifiedPaths.map((path) => [path, revertibleHunkIds(view.patches[path], reverted)])
    )
  }))
}

function revertedBy(
  targets: readonly TurnRevertTarget[],
  reply: StructuredAgentSessionTurnRevertReply
): string[] {
  if (!reply.ok) {
    return []
  }
  const paths = new Set(
    reply.files.filter((file) => file.state === 'reverted').map((file) => file.path)
  )
  return targets
    .filter((target) => paths.has(target.path))
    .flatMap((target) => (target.kind === 'hunks' ? target.hunkIds : [target.path]))
}

/** Sends one revert, unless this tab already has one running. */
export async function revertTurnChanges(
  tabId: string,
  source: TurnChangesTabSource,
  targets: TurnRevertTarget[],
  fence: number | undefined
): Promise<void> {
  if (viewOf(tabId).running) {
    return
  }
  update(tabId, (view) => ({ ...view, running: true, outcome: null }))
  const reply = await revertStructuredAgentSessionTurn(
    source.target,
    source.sessionId,
    source.turnId,
    targets,
    fence
  )
  const reverted = revertedBy(targets, reply)
  updateOpen(tabId, (view) => ({
    ...view,
    running: false,
    outcome: { targets, reply },
    done: [...view.done, ...reverted],
    selected: Object.fromEntries(
      Object.entries(view.selected).map(([path, ids]) => [
        path,
        ids.filter((id) => !reverted.includes(id))
      ])
    )
  }))
}

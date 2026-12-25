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
  patches: ReadonlyMap<string, TurnFilePatch>
  loadingAll: boolean
  running: boolean
  outcome: { targets: TurnRevertTarget[]; reply: StructuredAgentSessionTurnRevertReply } | null
  /** Hunk ids and whole-file paths this tab saw reverted, ahead of the journal. */
  done: readonly string[]
}

export const EMPTY_TURN_CHANGES_TAB_VIEW: TurnChangesTabView = {
  selected: new Map(),
  patches: new Map(),
  loadingAll: false,
  running: false,
  outcome: null,
  done: []
}

type TurnChangesTabState = { views: Record<string, TurnChangesTabView> }

export const useTurnChangesTabStore = create<TurnChangesTabState>()(() => ({ views: {} }))

/** One opening of a tab. Work started under it must never reach a later opening. */
type TabOpening = { closed: boolean; reading: Map<string, Promise<void>> }

const openings = new Map<string, TabOpening>()

function openingOf(tabId: string): TabOpening {
  const opening = openings.get(tabId) ?? { closed: false, reading: new Map() }
  openings.set(tabId, opening)
  return opening
}

function viewOf(tabId: string): TurnChangesTabView {
  return useTurnChangesTabStore.getState().views[tabId] ?? EMPTY_TURN_CHANGES_TAB_VIEW
}

function update(tabId: string, change: (view: TurnChangesTabView) => TurnChangesTabView): void {
  useTurnChangesTabStore.setState(({ views }) => ({
    views: { ...views, [tabId]: change(views[tabId] ?? EMPTY_TURN_CHANGES_TAB_VIEW) }
  }))
}

/** A reply for a tab that closed in the meantime must not bring its state back. */
function updateOpening(
  tabId: string,
  opening: TabOpening,
  change: (view: TurnChangesTabView) => TurnChangesTabView
): void {
  if (!opening.closed) {
    update(tabId, change)
  }
}

export function dropTurnChangesTab(tabId: string): void {
  const opening = openings.get(tabId)
  if (opening) {
    opening.closed = true
    openings.delete(tabId)
  }
  useTurnChangesTabStore.setState(({ views }) => {
    const { [tabId]: _dropped, ...rest } = views
    return { views: rest }
  })
}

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
  return loadPatch(tabId, openingOf(tabId), source, path)
}

function loadPatch(
  tabId: string,
  opening: TabOpening,
  source: TurnChangesTabSource,
  path: string
): Promise<void> {
  const patch = viewOf(tabId).patches.get(path)
  if (patch?.state === 'ready') {
    return Promise.resolve()
  }
  const pending = opening.reading.get(path)
  if (pending && patch?.state === 'loading') {
    return pending
  }
  const setPatch = (next: TurnFilePatch) => (view: TurnChangesTabView) => ({
    ...view,
    patches: new Map(view.patches).set(path, next)
  })
  update(tabId, setPatch({ state: 'loading' }))
  const read = readPatch(source, path)
    .then((next) => updateOpening(tabId, opening, setPatch(next)))
    .finally(() => opening.reading.delete(path))
  opening.reading.set(path, read)
  return read
}

export function toggleTurnHunk(tabId: string, path: string, hunkId: string, on: boolean): void {
  update(tabId, (view) => {
    const others = (view.selected.get(path) ?? []).filter((id) => id !== hunkId)
    return {
      ...view,
      selected: new Map(view.selected).set(path, on ? [...others, hunkId] : others)
    }
  })
}

export function clearTurnSelection(tabId: string): void {
  update(tabId, (view) => ({ ...view, selected: new Map() }))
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
  const opening = openingOf(tabId)
  update(tabId, (view) => ({ ...view, loadingAll: true }))
  await mapWithConcurrency(modifiedPaths, 4, async (path) => {
    if (!opening.closed) {
      await loadPatch(tabId, opening, source, path)
    }
  })
  updateOpening(tabId, opening, (view) => ({
    ...view,
    loadingAll: false,
    selected: new Map(
      modifiedPaths.map((path) => [path, revertibleHunkIds(path, view.patches.get(path), reverted)])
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
  const opening = openingOf(tabId)
  update(tabId, (view) => ({ ...view, running: true, outcome: null }))
  const reply = await revertStructuredAgentSessionTurn(
    source.target,
    source.sessionId,
    source.turnId,
    targets,
    fence
  )
  const reverted = revertedBy(targets, reply)
  updateOpening(tabId, opening, (view) => ({
    ...view,
    running: false,
    outcome: { targets, reply },
    done: [...view.done, ...reverted],
    selected: new Map(
      [...view.selected].map(([path, ids]) => [path, ids.filter((id) => !reverted.includes(id))])
    )
  }))
}

// A paired server whose main takes layout intents (`layout.intents.v1`) draws its workspaces in
// this window from its layout stream alone. A lost stream or connection leaves the last frames
// standing until the stream's next snapshot; only a server that turns out not to stream (unpaired,
// refusing, downgraded) returns its workspaces to the session.tabs mirror. session.tabs keeps
// flowing for terminal handles, statuses and page content either way.

import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { parseRemoteRuntimePtyId } from '../../../shared/remote-runtime-pty-id'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import { toWebTerminalSurfaceTabId } from '../../../shared/terminal-surface-id'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REOPEN_HELD_PANES_CAPABILITY
} from '../../../shared/workspace-layout/layout-intents-capability'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from './runtime-host-connection-state'
import {
  createServerLayoutFrameTranslator,
  type ServerTerminalHandleOf
} from './server-layout-frame-ids'
import { withClientView } from './server-layout-frame-client-view'
import { serverHeldPanes, showServerLayoutHeldPanes } from './server-held-panes'
import { createServerViewReport, onServerControlConnected } from './server-layout-view-report'
import { openWorkspaceLayoutFrameSync } from './workspace-layout-frame-sync'
import { mirroredRuntimeEnvironmentIdForWorkspace } from './web-session-tabs-sync/mirrored-workspace-owner'
import {
  isFrameDrawnServerWorkspace,
  mirroredTerminalHandle,
  onMirroredTerminalHandlesChanged,
  resyncMirroredServerWorkspace,
  setFrameDrawnServerWorkspaces
} from './web-session-tabs-sync/frame-drawn-server-workspaces'

type FramesStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
  subscribe: (listener: (state: AppState) => void) => () => void
}

type ServerFrames = {
  /** Ends the stream, leaving its workspaces as drawn; answers which ones the mirror must not write. */
  close: () => ReadonlySet<string>
}

/**
 * Leaves the mirror only the workspaces outside `keys`. One that `owns` still calls this server's
 * and that leaves the set keeps its frame tree until a fresh session.tabs snapshot replaces it.
 */
function gateServerWorkspaces(
  environmentId: string,
  previous: ReadonlySet<string>,
  keys: ReadonlySet<string>,
  owns: (key: string) => boolean
): void {
  setFrameDrawnServerWorkspaces(environmentId, keys)
  for (const key of previous) {
    if (!keys.has(key) && owns(key)) {
      resyncMirroredServerWorkspace(environmentId, key).catch((error: unknown) => {
        console.warn('[layout-owner] a server workspace could not return to the mirror:', error)
      })
    }
  }
}

/**
 * Workspaces this server's stream draws: every one it owns, visited here or not. The sidebar, Cmd-J
 * and agent rows read their tabs, and once gated nothing else writes them.
 */
function serverDraws(environmentId: string): (state: AppState) => (key: string) => boolean {
  return (state) => (key) => mirroredRuntimeEnvironmentIdForWorkspace(state, key) === environmentId
}

/** The handle this window's pane shows, which outlives a lost connection and a pending surface. */
function drawnTerminalHandle(store: FramesStore, environmentId: string): ServerTerminalHandleOf {
  return (hostTabId, leafId) => {
    const layout = store.getState().terminalLayoutsByTabId[toWebTerminalSurfaceTabId(hostTabId)]
    const ptyId = layout?.ptyIdsByLeafId?.[leafId]
    const drawn = ptyId ? parseRemoteRuntimePtyId(ptyId) : null
    return drawn?.environmentId === environmentId ? drawn.handle : null
  }
}

function openServerFrames(
  store: FramesStore,
  environmentId: string,
  /** An earlier stream's workspaces, still drawn as its frames left them. */
  inherited: ReadonlySet<string>
): ServerFrames {
  const translator = createServerLayoutFrameTranslator(
    environmentId,
    (worktreeId) => (hostTabId, leafId) =>
      mirroredTerminalHandle(environmentId, worktreeId, hostTabId, leafId),
    drawnTerminalHandle(store, environmentId)
  )
  const owns = (key: string): boolean =>
    mirroredRuntimeEnvironmentIdForWorkspace(store.getState(), key) === environmentId
  let gated = inherited
  /** From the stream's first snapshot: only then do its frames draw. */
  let live = false
  const gate = (keys: ReadonlySet<string>): void => {
    const previous = gated
    gated = keys
    gateServerWorkspaces(environmentId, previous, keys, owns)
  }
  /** Gates the workspaces the stream holds that are this server's; returns the ones newly gated. */
  const regate = (): string[] => {
    const keys = new Set(translator.keys().filter(owns))
    const added = [...keys].filter((key) => !gated.has(key))
    if (added.length > 0 || keys.size !== gated.size) {
      gate(keys)
    }
    return added
  }
  /** The banner shows the held panes of the workspaces these frames draw, when the server can reopen them. */
  const showHeld = (): void => {
    const status = lastVerifiedRuntimeStatus(
      store.getState().runtimeStatusByEnvironmentId.get(environmentId)
    )
    const reopens = status?.capabilities?.includes(LAYOUT_REOPEN_HELD_PANES_CAPABILITY) === true
    showServerLayoutHeldPanes(
      environmentId,
      live && reopens
        ? serverHeldPanes([...gated].flatMap((key) => translator.serverLayout(key) ?? []))
        : []
    )
  }
  const draws = serverDraws(environmentId)
  const viewReport = createServerViewReport(environmentId)
  /** The server may hold none of this window's reports: a new stream or control socket. */
  const reportCurrent = (): void => {
    if (live) {
      viewReport.update(store.getState().activeGroupIdByWorktree, gated)
    }
  }
  const reportAgain = (): void => {
    viewReport.reset()
    reportCurrent()
  }
  const stopControlWatch = onServerControlConnected(environmentId, reportAgain)
  /** True while the sync writes a frame: a group it moves is the server's doing, not the user's. */
  let applyingFrames = false
  const frameStore: FramesStore = {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe(listener),
    setState: (patch) => {
      const previous = applyingFrames
      applyingFrames = true
      try {
        store.setState(patch)
      } finally {
        applyingFrames = previous
      }
    }
  }

  const sync = openWorkspaceLayoutFrameSync(frameStore, {
    target: { kind: 'environment', environmentId },
    // Only gated workspaces: a handed-back one is the mirror's, whatever the frozen frames still hold.
    draws: (state) => {
      const ours = draws(state)
      return (key) => gated.has(key) && ours(key)
    },
    translate: (frame) => {
      const translated = translator.translate(frame)
      live ||= frame.type === 'snapshot'
      if (frame.type === 'snapshot') {
        viewReport.reset()
        // Two hops, past the flush the sync queues after this returns: if applying the snapshot
        // changed nothing in the store, nothing has re-sent the view yet.
        queueMicrotask(() => queueMicrotask(reportCurrent))
      }
      // Before the frame shows: the mirror must not write a workspace the frames now draw.
      regate()
      showHeld()
      return translated
    },
    withOwnView: (state, built, keys) => withClientView(environmentId, state, built, keys),
    onStatus: (status) => {
      if (status.state === 'refused') {
        live = false
        gate(new Set())
        showHeld()
      }
    }
  })
  // A workspace can turn out to be this server's after its snapshot (pairing just finished): it is
  // gated, then drawn, as the routing that names it arrives.
  let routing: unknown[] = []
  const stopRouting = store.subscribe((state) => {
    if (live) {
      viewReport.update(state.activeGroupIdByWorktree, gated, applyingFrames)
    }
    const next = routingInputs(state)
    if (sameValues(next, routing)) {
      return
    }
    routing = next
    const added = live ? regate() : []
    showHeld()
    if (added.length > 0) {
      // The mirror may have drawn them meanwhile.
      sync.redraw(added)
    }
  })
  const stopHandles = onMirroredTerminalHandlesChanged((environment, worktreeId) => {
    const frame = environment === environmentId ? translator.rebind(worktreeId) : null
    if (frame) {
      sync.receive(frame)
    }
  })
  sync.start()
  return {
    close: () => {
      stopRouting()
      stopHandles()
      stopControlWatch()
      sync.close()
      showServerLayoutHeldPanes(environmentId, [])
      return gated
    }
  }
}

/** Opens one stream per reachable server advertising the capability and reopens it on a new runtime,
 *  pairing or connection; a server removed or no longer advertising it goes back to the mirror. */
export function installServerLayoutFrames(store: FramesStore): () => void {
  const open = new Map<string, { identity: string; frames: ServerFrames }>()
  /** Streams closed with their server: environment → the workspaces its last frames still draw. */
  const parked = new Map<string, ReadonlySet<string>>()
  const returnToMirror = (environmentId: string, keys: ReadonlySet<string>): void =>
    gateServerWorkspaces(
      environmentId,
      keys,
      new Set(),
      (key) => mirroredRuntimeEnvironmentIdForWorkspace(store.getState(), key) === environmentId
    )
  let inputs: unknown[] = []
  const reconcile = (state: AppState): void => {
    const next = [state.runtimeEnvironments, state.runtimeStatusByEnvironmentId]
    if (sameValues(next, inputs)) {
      return
    }
    inputs = next
    const wanted = new Map<string, string>()
    const streaming = new Set<string>()
    for (const environment of state.runtimeEnvironments) {
      const entry = state.runtimeStatusByEnvironmentId.get(environment.id)
      const status = lastVerifiedRuntimeStatus(entry)
      // Why every paired server, not the focused one: each draws only the workspaces it owns.
      if (!status?.capabilities?.includes(LAYOUT_INTENTS_RUNTIME_CAPABILITY)) {
        continue
      }
      streaming.add(environment.id)
      if (!isDisconnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))) {
        wanted.set(
          environment.id,
          `${status.runtimeId}|${environment.pairingRevision ?? environment.createdAt}|${entry?.connectionGeneration ?? 0}`
        )
      }
    }
    for (const [environmentId, entry] of open) {
      if (wanted.get(environmentId) !== entry.identity) {
        open.delete(environmentId)
        parked.set(environmentId, entry.frames.close())
      }
    }
    for (const [environmentId, keys] of parked) {
      if (!streaming.has(environmentId)) {
        parked.delete(environmentId)
        returnToMirror(environmentId, keys)
      }
    }
    for (const [environmentId, identity] of wanted) {
      if (!open.has(environmentId)) {
        const frames = openServerFrames(
          store,
          environmentId,
          parked.get(environmentId) ?? new Set()
        )
        parked.delete(environmentId)
        open.set(environmentId, { identity, frames })
      }
    }
  }
  reconcile(store.getState())
  const stop = store.subscribe(reconcile)
  return () => {
    stop()
    for (const [environmentId, { frames }] of open) {
      parked.set(environmentId, frames.close())
    }
    open.clear()
    for (const [environmentId, keys] of parked) {
      returnToMirror(environmentId, keys)
    }
    parked.clear()
  }
}

/** The store slices a workspace's owning server derives from. */
function routingInputs(state: AppState): unknown[] {
  return [
    state.repos,
    state.worktreesByRepo,
    state.detectedWorktreesByRepo,
    state.projectGroups,
    state.restoredRuntimeHostIdByWorkspaceSessionKey,
    state.runtimeEnvironments,
    state.runtimeStatusByEnvironmentId
  ]
}

/** Compared by reference: store slices are replaced, never edited in place. */
function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

let installed: (() => void) | null = null

/** After restore: each capable paired server's workspaces draw from its stream from now on. */
export function showServerLayoutFrames(): void {
  // Kept for the document's life: a re-run boot reuses the streams already open.
  installed ??= installServerLayoutFrames(useAppStore)
  if (import.meta.env.MODE === 'e2e') {
    window.__isFrameDrawnServerWorkspaceE2E = isFrameDrawnServerWorkspace
  }
}

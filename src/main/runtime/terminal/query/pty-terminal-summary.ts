import { QuirkyRuntimeWithGetPtyRecordForPaneKey } from '../../orchestration/terminal-pane-mail-routing'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../runtime-terminal-state-records'
import type { ResolvedWorktree } from '../../runtime-worktree-path-identity'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { RuntimeTerminalRead, RuntimeTerminalSummary } from '../../../../shared/runtime-types'
import { getLatestPtyTitle } from '../../runtime-worktree-status-projection'
import { resolveTerminalTabTitle } from '../../../../shared/tab-title-resolution'
import { makePaneKey, parsePaneKey } from '../../../../shared/stable-pane-id'
import {
  ptyHoldsRecordedSurface,
  type PtySurfaceTopology
} from '../../pty-recorded-surface-topology'
import type { PtyIncarnationHandleRecord } from '../../quirky-runtime-core'
import type { TerminalHandleRecord } from '../../runtime-terminal-contracts'
import { readTerminalTail } from '../../terminal-tail-read'
import { structuredWorkerTerminalRefusal } from '../../structured-worker-terminal-refusal'
import { randomUUID } from 'node:crypto'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/layout-owner-switch'
import { startedMainTerminalSurfaces } from '../surface/main-terminal-surfaces'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/runtime-types'
import type { OrchestrationMailboxLeaf } from '../../orchestration/mailbox-owner'
import { ptyMailboxLeaf } from '../../orchestration/pty-mailbox-leaf'
import { terminalAgentSessionId } from '../identity/terminal-agent-session-id'

export type PtyLaneMailboxTarget = {
  leaf: OrchestrationMailboxLeaf
  pty: RuntimePtyWorktreeRecord
  handle: string
}

export type LiveTerminalPty = ReturnType<
  QuirkyRuntimeWithBuildPtyTerminalSummary['getLivePtyForHandle']
>

export abstract class QuirkyRuntimeWithBuildPtyTerminalSummary extends QuirkyRuntimeWithGetPtyRecordForPaneKey {
  protected abstract bindPtyIncarnationHandle(
    retained: PtyIncarnationHandleRecord,
    leaf: RuntimeLeafRecord
  ): void

  protected ptySurfaceTopology(): PtySurfaceTopology {
    return {
      graphSequence: this.graphSequence,
      ptyIdHoldingPane: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId))?.ptyId
    }
  }

  protected buildPtyTerminalSummary(
    pty: RuntimePtyWorktreeRecord,
    worktreesById: Map<string, ResolvedWorktree>
  ): RuntimeTerminalSummary {
    const worktree = worktreesById.get(pty.worktreeId)

    const pane = parsePaneKey(pty.paneKey ?? '')
    const orphaned = !ptyHoldsRecordedSurface(pty, this.ptySurfaceTopology())
    const processTitle = getLatestPtyTitle(this.getPtyDisplayRecord(pty))
    // An unshown terminal is named as its saved tab shows it, found by PTY id.
    const title = orphaned
      ? (pty.manualTitle ?? this.getUnshownPtyTitle(pty, processTitle))
      : (this.getPtyManualTitle(pty, false) ?? processTitle)
    const paneTitle =
      orphaned || !pty.tabId || !pane
        ? null
        : this.getSavedPaneTitle(pty.worktreeId, pty.tabId, pane.leafId)
    // A live process awaiting its pane binding is not evidence of an orphan.
    if (
      orphaned &&
      (this.pendingPtyRegistrationIncarnations.has(pty.ptyId) ||
        this.terminalMutationLock.hasActiveSpawns(worktreeIdentityKey(pty.worktreeId)))
    ) {
      throw new Error('terminal_surface_ownership_unavailable')
    }
    return {
      handle: this.issuePtyHandle(pty),
      ptyId: pty.ptyId,
      incarnationId: pty.incarnationId,
      quirkySessionId: terminalAgentSessionId(pty),
      orphaned,
      ...(orphaned && pane && pane.tabId === pty.tabId && pty.paneKey
        ? { recordedPaneKey: pty.paneKey }
        : {}),
      worktreeId: pty.worktreeId,
      worktreePath: worktree?.path ?? '',
      branch: worktree?.branch ?? '',
      tabId: orphaned ? `pty:${pty.ptyId}` : pty.tabId!,
      // SAFETY: A later binding read does not prove the cached pane was present.
      leafId: orphaned ? `pty:${pty.ptyId}` : pane!.leafId,
      title,
      ...(paneTitle ? { paneTitle } : {}),
      connected: pty.connected,
      writable: pty.connected,
      lastOutputAt: pty.lastOutputAt,
      preview: pty.preview,
      ...(pty.lastExitCause ? { exitCause: pty.lastExitCause } : {}),
      ...this.terminalExecutionHostField(pty.ptyId, pty.worktreeId),
      ...this.resolvePaneAgentIdentityField(
        pty.launchAgent ?? pty.launchCommandAgent,
        pty.foregroundAgent,
        processTitle,
        pty.paneKey ?? null
      )
    }
  }

  /** An unshown terminal's name as the tab bar shows it, from the saved tab that holds its PTY. */
  private getUnshownPtyTitle(
    pty: RuntimePtyWorktreeRecord,
    processTitle: string | null
  ): string | null {
    const tab = this.getWorkspaceSessionForWorktree(pty.worktreeId)?.tabsByWorktree[
      pty.worktreeId
    ]?.find((saved) => saved.ptyId === pty.ptyId)
    if (!tab) {
      return processTitle
    }
    const generatedTitlesEnabled = this.store?.getSettings?.()?.tabAutoGenerateTitle === true
    return (
      resolveTerminalTabTitle(
        { ...tab, title: processTitle ?? tab.title },
        generatedTitlesEnabled
      ) || null
    )
  }

  /** The terminal's manual name: its saved tab's, or the rename's while no saved tab holds it. */
  protected getPtyManualTitle(pty: RuntimePtyWorktreeRecord, orphaned: boolean): string | null {
    const tab = orphaned ? undefined : this.findSavedTerminalTab(pty.worktreeId, pty.tabId)
    return tab ? tab.customTitle?.trim() || null : (pty.manualTitle ?? null)
  }

  /** A saved tab's manual name, for rows built before a PTY record exists. */
  protected getSavedTerminalTabCustomTitle(
    worktreeId: string,
    tabId: string | null
  ): string | null {
    return this.findSavedTerminalTab(worktreeId, tabId)?.customTitle?.trim() || null
  }

  private findSavedTerminalTab(worktreeId: string, tabId: string | null) {
    return this.getWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree[worktreeId]?.find(
      (candidate) => candidate.id === tabId
    )
  }

  protected getLiveLeafForHandle(handle: string): {
    record: TerminalHandleRecord
    leaf: RuntimeLeafRecord
  } {
    this.assertGraphReady()
    const record = this.handles.get(handle)
    if (!record || record.runtimeId !== this.runtimeId) {
      // A structured worker's handle is not stale — nothing went dead. It names a live agent
      // session that simply has no terminal, and saying `terminal_handle_stale` sent callers
      // hunting for a remint that will never exist. Read paths (`terminal read`,
      // `isTerminalRunningAgent`, the identity probe) answer for it BEFORE reaching here.
      throw structuredWorkerTerminalRefusal(handle, this._orchestrationDb)
    }
    if (record.rendererGraphEpoch !== this.rendererGraphEpoch) {
      throw new Error('terminal_handle_stale')
    }

    const leaf = this.leaves.get(this.getLeafKey(record.tabId, record.leafId))
    if (!leaf || leaf.ptyId !== record.ptyId || leaf.ptyGeneration !== record.ptyGeneration) {
      throw new Error('terminal_handle_stale')
    }
    return { record, leaf }
  }

  /** The mailbox pane a handle names: its graph leaf, else its pane-less PTY's (headless serve). */
  protected getOrchestrationMailboxLeafForHandle(handle: string): OrchestrationMailboxLeaf {
    this.assertGraphReady()
    const live = this.getLivePtyForHandle(handle)
    const target = live && this.getPtyLaneMailboxTargetForPty(live.pty)
    return target?.handle === handle ? target.leaf : this.getLiveLeafForHandle(handle).leaf
  }

  /** A pane no window publishes; the graph's leaf, when present, stays authoritative. */
  protected getPtyLaneMailboxTarget(leafKey: string): PtyLaneMailboxTarget | null {
    const split = leafKey.indexOf('::')
    if (split === -1 || !this.servesHeadlessMailboxLane() || this.leaves.has(leafKey)) {
      return null
    }
    const paneKey = makePaneKey(leafKey.slice(0, split), leafKey.slice(split + 2))
    const target = this.getPtyLaneMailboxTargetForPty(this.getPtyRecordForPaneKey(paneKey))
    return target && this.getLeafKey(target.leaf.tabId, target.leaf.leafId) === leafKey
      ? target
      : null
  }

  protected getPtyLaneMailboxTargetForPty(
    pty: RuntimePtyWorktreeRecord | null | undefined
  ): PtyLaneMailboxTarget | null {
    if (!pty?.connected || !this.servesHeadlessMailboxLane()) {
      return null
    }
    const pane = parsePaneKey(pty.paneKey ?? '')
    if (
      !pane ||
      // A pane a window retracted before it closed stays an orphan, as the summary reports it.
      !ptyHoldsRecordedSurface(pty, this.ptySurfaceTopology()) ||
      this.leaves.has(this.getLeafKey(pane.tabId, pane.leafId)) ||
      this.getLeavesForPty(pty.ptyId).length > 0
    ) {
      return null
    }
    // Two live PTYs claiming one pane (a retained predecessor) leave no owner to type into.
    for (const other of this.ptysById.values()) {
      if (other !== pty && other.connected && other.paneKey === pty.paneKey) {
        return null
      }
    }
    const handle = this.handleByPtyId.get(pty.ptyId)
    if (!handle || this.getLivePtyForHandle(handle)?.pty !== pty) {
      return null
    }
    return { leaf: ptyMailboxLeaf(pane, pty), pty, handle }
  }

  /** Whether a handle names a terminal; a cancelled promotion clears records the PTY still owns. */
  protected hasMailboxTerminalHandle(handle: string): boolean {
    return (
      this.handles.has(handle) ||
      (this.servesHeadlessMailboxLane() && this.getLivePtyForHandle(handle) !== null)
    )
  }

  /** Off a headless graph the lane has no say; on one, only its single pane owner is typed into. */
  protected headlessMailboxLaneAdmitsPty(pty: RuntimePtyWorktreeRecord): boolean {
    return !this.servesHeadlessMailboxLane() || this.getPtyLaneMailboxTargetForPty(pty) !== null
  }

  /**
   * Only a ready headless graph lacks leaves by design. A window's empty or unavailable graph
   * (reload, crash, unmounted pane) must keep failing closed rather than typing into its PTYs.
   */
  private servesHeadlessMailboxLane(): boolean {
    return this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID && this.graphStatus === 'ready'
  }

  protected getLivePtyForHandle(handle: string): {
    record: TerminalHandleRecord
    pty: RuntimePtyWorktreeRecord
  } | null {
    let record = this.handles.get(handle)
    if (!record) {
      const ptyId = [...this.handleByPtyId.entries()].find(
        ([, mappedHandle]) => mappedHandle === handle
      )?.[0]
      const pty = ptyId ? this.ptysById.get(ptyId) : null
      if (pty) {
        // Why: graph reload clears renderer handle records, but runtime-owned PTY handles remain the caller's control identity.
        this.issuePtyHandle(pty)
        record = this.handles.get(handle)
      }
    }
    if (
      !record ||
      record.runtimeId !== this.runtimeId ||
      !(record.tabId.startsWith('pty:') || this.windowlessOwnHandle(handle, record))
    ) {
      return null
    }
    if (!record.ptyId) {
      return null
    }
    const pty = this.ptysById.get(record.ptyId)
    if (!pty || pty.ptyId !== record.ptyId) {
      return null
    }
    // Why: renderer adoption can race with CLI reads; keep ptyId → handle populated so summaries don't mint a second handle for the same terminal.
    this.handleByPtyId.set(record.ptyId, handle)
    return { record, pty }
  }

  /**
   * Layout-owner builds with no window: main lists its own panes, so the pane main binds a
   * terminal to adopts the terminal's own handle (the one it was created under). Before main
   * listed panes with no window, that handle stayed the terminal's; it still names the terminal,
   * as it did. With a window, the adopted handle is the pane's, as a window graph's adoption is.
   * The own-handle check stands in for the pane's epoch fence: a new incarnation drops it.
   */
  private windowlessOwnHandle(handle: string, record: TerminalHandleRecord): boolean {
    if (
      !QUIRKY_LAYOUT_OWNER_IS_MAIN ||
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID ||
      !record.ptyId ||
      this.handleByPtyId.get(record.ptyId) !== handle
    ) {
      return false
    }
    const pane = startedMainTerminalSurfaces(this)?.findPaneForPty(record.ptyId)
    return pane?.tabId === record.tabId && pane.leafId === record.leafId
  }

  protected assertLiveTerminalHandleTargetsPty(handle: string, expectedPtyId: string): void {
    const runtimePty = this.getLivePtyForHandle(handle)
    if (runtimePty) {
      if (runtimePty.pty.ptyId !== expectedPtyId) {
        throw new Error('terminal_handle_stale')
      }
      return
    }
    const { leaf } = this.getLiveLeafForHandle(handle)
    if (leaf.ptyId !== expectedPtyId) {
      throw new Error('terminal_handle_stale')
    }
  }

  protected readPtyTerminal(
    handle: string,
    pty: RuntimePtyWorktreeRecord,
    opts: { cursor?: number; limit?: number } = {}
  ): RuntimeTerminalRead {
    return readTerminalTail({
      handle,
      status: pty.connected ? 'running' : pty.lastExitCode !== null ? 'exited' : 'unknown',
      previewLines: pty.tailBuffer,
      completedLines: pty.tailTranscriptBuffer,
      partialLine: pty.tailPartialLine,
      completedLineCount: pty.tailLinesTotal,
      bufferTruncated: pty.tailTruncated,
      cursor: opts.cursor,
      limit: opts.limit
    })
  }

  protected issueHandle(leaf: RuntimeLeafRecord): string {
    const leafKey = this.getLeafKey(leaf.tabId, leaf.leafId)
    const existingHandle = this.handleByLeafKey.get(leafKey)
    if (existingHandle) {
      const existingRecord = this.handles.get(existingHandle)
      if (
        existingRecord &&
        existingRecord.rendererGraphEpoch === this.rendererGraphEpoch &&
        existingRecord.ptyId === leaf.ptyId &&
        existingRecord.ptyGeneration === leaf.ptyGeneration
      ) {
        return existingHandle
      }
    }

    const preAllocatedHandle = this.adoptPreAllocatedHandle(leaf)
    if (preAllocatedHandle) {
      return preAllocatedHandle
    }
    const incarnationId = leaf.ptyId ? (this.ptysById.get(leaf.ptyId)?.incarnationId ?? null) : null
    const retained = leaf.ptyId ? this.handleByPtyIncarnation.get(leaf.ptyId) : undefined
    if (retained && leaf.ptyId && retained.incarnationId !== incarnationId) {
      this.invalidatePtyIncarnationHandle(leaf.ptyId)
    } else if (retained) {
      this.bindPtyIncarnationHandle(retained, leaf)
      return retained.handle
    }
    const handle = `term_${randomUUID()}`
    this.syntheticTerminalHandles.add(handle)
    this.handles.set(handle, {
      handle,
      runtimeId: this.runtimeId,
      rendererGraphEpoch: this.rendererGraphEpoch,
      worktreeId: leaf.worktreeId,
      tabId: leaf.tabId,
      leafId: leaf.leafId,
      ptyId: leaf.ptyId,
      ptyGeneration: leaf.ptyGeneration
    })
    this.handleByLeafKey.set(leafKey, handle)
    if (leaf.ptyId) {
      this.handleByPtyIncarnation.set(leaf.ptyId, { handle, incarnationId, leafKey })
    }
    return handle
  }
}

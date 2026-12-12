import { QuirkyRuntimeWithMailboxTerminalIdentity } from '../../orchestration/mailbox-terminal-identity'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../runtime-terminal-state-records'
import type { ResolvedWorktree } from '../../runtime-worktree-path-identity'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { RuntimeTerminalRead, RuntimeTerminalSummary } from '../../../../shared/runtime-types'
import { getLatestPtyTitle } from '../../runtime-worktree-status-projection'
import { resolveTerminalTabTitle } from '../../../../shared/tab-title-resolution'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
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
import { terminalAgentSessionId } from '../identity/terminal-agent-session-id'
import { getPtyExecutionHost } from '../../../../shared/terminal-execution-host'

export type LiveTerminalPty = ReturnType<
  QuirkyRuntimeWithBuildPtyTerminalSummary['getLivePtyForHandle']
>

export abstract class QuirkyRuntimeWithBuildPtyTerminalSummary extends QuirkyRuntimeWithMailboxTerminalIdentity {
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

  /** The terminal a handle names: its runtime PTY, the PTY its retained handle was issued for, or the PTY its window pane shows. */
  protected getTerminalPtyForHandle(
    handle: string,
    mode?: 'observation'
  ): { pty: RuntimePtyWorktreeRecord } {
    const pty =
      this.getLivePtyForHandle(handle, mode)?.pty ??
      this.getRetainedHandlePty(handle) ??
      this.ptysById.get(this.getLiveLeafForHandle(handle).leaf.ptyId ?? '')
    if (!pty) {
      throw new Error('terminal_handle_stale')
    }
    return { pty }
  }

  /** A pane-issued handle outlives the graph (a reload) while its PTY keeps the incarnation it was issued for. */
  protected getRetainedHandlePty(handle: string): RuntimePtyWorktreeRecord | undefined {
    const [ptyId, retained] =
      [...this.handleByPtyIncarnation].find(([, r]) => r.handle === handle) ?? []
    const pty = ptyId ? this.ptysById.get(ptyId) : undefined
    return retained?.incarnationId && pty?.incarnationId === retained.incarnationId
      ? pty
      : undefined
  }

  /** Whether a handle names a terminal, including one a graph reload cleared the record of. */
  protected hasMailboxTerminalHandle(handle: string): boolean {
    const named = this.getLivePtyForHandle(handle)?.pty ?? this.getRetainedHandlePty(handle)
    return this.handles.has(handle) || named !== undefined
  }

  protected getLivePtyForHandle(
    handle: string,
    mode?: 'observation' | 'explicit-close'
  ): {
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
    if (!record || record.runtimeId !== this.runtimeId || !record.ptyId) {
      return null
    }
    const pty = this.ptysById.get(record.ptyId)
    if (!pty || pty.ptyId !== record.ptyId) {
      return null
    }
    if (
      !record.tabId.startsWith('pty:') &&
      !this.windowlessOwnHandle(handle, record) &&
      !(mode === 'observation' && this.canObserveDetachedLocalPty(record, pty)) &&
      !(mode === 'explicit-close' && this.canCloseDetachedLaunchedPty(record, pty))
    ) {
      return null
    }
    // Why: renderer adoption can race with CLI reads; keep ptyId → handle populated so summaries don't mint a second handle for the same terminal.
    this.setPtyHandle(record.ptyId, handle)
    return { record, pty }
  }

  /** Read and wait authority is not close authority: a stop also needs this record to be the PTY's only handle. */
  private canCloseDetachedLaunchedPty(
    record: TerminalHandleRecord,
    pty: RuntimePtyWorktreeRecord
  ): boolean {
    return (
      this.canObserveDetachedLocalPty(record, pty) &&
      ![...this.handles.values()].some(
        (other) => other.handle !== record.handle && other.ptyId === pty.ptyId
      )
    )
  }

  private canObserveDetachedLocalPty(
    record: TerminalHandleRecord,
    pty: RuntimePtyWorktreeRecord
  ): boolean {
    // A fallback list row describes a process, not permission to reuse its former pane.
    return (
      this.handleByPtyId.get(pty.ptyId) === record.handle &&
      record.worktreeId === pty.worktreeId &&
      !pty.worktreeInferredFromCwd &&
      pty.incarnationId !== null &&
      record.ptyIncarnationId === pty.incarnationId &&
      !pty.connectionId &&
      !pty.isWsl &&
      !pty.wslDistro &&
      getPtyExecutionHost(pty.ptyId) === null &&
      !this.pendingPtyRegistrationIncarnations.has(pty.ptyId) &&
      !this.leaves.has(this.getLeafKey(record.tabId, record.leafId)) &&
      !this.leafExistsForPty(pty.ptyId) &&
      !ptyHoldsRecordedSurface(pty, this.ptySurfaceTopology())
    )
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
    if (this.getTerminalPtyForHandle(handle).pty.ptyId !== expectedPtyId) {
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
      this.wakeMailForNewPtyHandle(leaf.ptyId)
    }
    return handle
  }
}

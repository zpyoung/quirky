import { QuirkyRuntimeWithResolveKnownWorkspaceFileTarget } from '../../workspaces/known-workspace-file-target'
import type { PtyIncarnationId } from '../../../../shared/pty-incarnation'
import { getPtyExecutionHost } from '../../../../shared/terminal-execution-host'
import {
  getConnectionExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host'
import type { RuntimePtyWorktreeRecord } from '../../runtime-terminal-state-records'

export abstract class QuirkyRuntimeWithInvalidateAllHandlesForPty extends QuirkyRuntimeWithResolveKnownWorkspaceFileTarget {
  protected abstract getOrCreatePtyWorktreeRecord(ptyId: string): RuntimePtyWorktreeRecord | null

  protected invalidateAllHandlesForPty(ptyId: string, preserveHandle?: string): Set<string> {
    const incarnationHandle = this.handleByPtyIncarnation.get(ptyId)?.handle
    const preallocatedHandle = this.handleByPtyId.get(ptyId)
    const invalidated = new Set<string>()
    if (incarnationHandle && incarnationHandle !== preserveHandle) {
      this.handleByPtyIncarnation.delete(ptyId)
      invalidated.add(incarnationHandle)
    } else if (incarnationHandle) {
      // The retained handle no longer describes the old incarnation. Keep its direct alias,
      // when requested, but discard the incarnation-specific leaf record.
      this.handleByPtyIncarnation.delete(ptyId)
    }
    if (preallocatedHandle && preallocatedHandle !== preserveHandle) {
      this.handleByPtyId.delete(ptyId)
      invalidated.add(preallocatedHandle)
    }
    for (const [handle, record] of this.handles) {
      if (record.ptyId === ptyId && handle !== preserveHandle) {
        invalidated.add(handle)
      }
    }
    for (const handle of invalidated) {
      this.handles.delete(handle)
      this.syntheticTerminalHandles.delete(handle)
    }
    for (const waiter of this.terminalWaiters.forPty(ptyId)) {
      // Waits end with the process they named; only the surviving alias carries its waits over.
      if (waiter.handle !== preserveHandle) {
        this.terminalWaiters.reject(waiter, 'terminal_handle_stale')
      }
    }
    for (const [leafKey, handle] of this.handleByLeafKey) {
      if (invalidated.has(handle) || (preserveHandle !== undefined && handle === preserveHandle)) {
        this.handleByLeafKey.delete(leafKey)
      }
    }
    if (preserveHandle !== undefined) {
      // The direct alias is the only identity retained across an incarnation
      // change. Renderer records point at the predecessor pane generation and
      // must be rebuilt by graph sync (or issuePtyHandle) before use.
      this.handles.delete(preserveHandle)
      this.syntheticTerminalHandles.delete(preserveHandle)
    }
    return invalidated
  }

  protected replaceSyntheticTerminalHandlesForRestoredPty(
    ptyId: string,
    controllerHandle: string
  ): boolean {
    // a replayed predecessor handle cannot be registered, so keep the replacement's live handle
    if (this.pendingPtyHandleReplacementFences.get(ptyId)?.staleHandles.has(controllerHandle)) {
      return false
    }
    const boundHandles = new Set<string>()
    const directHandle = this.handleByPtyId.get(ptyId)
    if (directHandle) {
      boundHandles.add(directHandle)
    }
    for (const [handle, record] of this.handles) {
      if (record.ptyId === ptyId) {
        boundHandles.add(handle)
      } else if (handle === controllerHandle) {
        return false
      }
    }
    for (const [otherPtyId, handle] of this.handleByPtyId) {
      if (otherPtyId !== ptyId && handle === controllerHandle) {
        return false
      }
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      const handle = this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId))
      if (handle) {
        boundHandles.add(handle)
      }
    }
    if (
      boundHandles.size === 0 ||
      [...boundHandles].some(
        (handle) => handle === controllerHandle || !this.syntheticTerminalHandles.has(handle)
      )
    ) {
      return false
    }
    this.invalidateAllHandlesForPty(ptyId)
    return true
  }

  // Why: adoption is best-effort restart recovery and must be first-wins.
  // Re-keying a pty that already has a handle this session would strand
  // waiters registered under the old handle, and provider-reported values
  // are not trusted to be collision-free — a handle bound to a different
  // pty must never be stolen by a later report.
  protected isTerminalHandleAdoptionBlocked(ptyId: string, handle: string): boolean {
    if (this.handleByPtyId.get(ptyId) ?? this.findHandleForPtyRecord(ptyId)) {
      return true
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      const issued = this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId))
      if (issued && issued !== handle) {
        return true
      }
    }
    const existingRecord = this.handles.get(handle)
    if (existingRecord && existingRecord.ptyId !== ptyId) {
      return true
    }
    for (const [otherPtyId, otherHandle] of this.handleByPtyId) {
      if (otherHandle === handle && otherPtyId !== ptyId) {
        return true
      }
    }
    return false
  }

  protected invalidatePtyControllerInventoryForLifecycle(
    ptyId: string,
    connectionId?: string | null
  ): void {
    const generation = ++this.ptyControllerInventorySequence
    const hostId = getPtyExecutionHost(ptyId)
    if (hostId === 'foreign' || (hostId && parseExecutionHostId(hostId)?.kind === 'runtime')) {
      this.ptyControllerAggregateInventoryGeneration = generation
      return
    }
    const connection =
      connectionId === undefined ? this.ptysById.get(ptyId)?.connectionId : connectionId
    const providerKey = hostId ?? getConnectionExecutionHostId(connection)
    // A pending census predates this admission or exit, including legacy IDs without an incarnation.
    this.ptyControllerInventoryGenerationByProvider.set(providerKey, generation)
  }

  onPtySpawned(
    ptyId: string,
    incarnationId?: PtyIncarnationId,
    options: { awaitsRegistration?: boolean } = {}
  ): void {
    this.invalidatePtyControllerInventoryForLifecycle(ptyId)
    const existingPty = this.ptysById.get(ptyId)
    if (
      existingPty &&
      incarnationId !== undefined &&
      existingPty.incarnationId !== null &&
      existingPty.incarnationId !== incarnationId
    ) {
      // Providers announce a child before the commit binds its pane. Fence the
      // predecessor now so a reused id cannot route through its old handle in
      // that gap.
      this.rememberPtyHandleReplacementFence(
        ptyId,
        incarnationId,
        this.invalidateAllHandlesForPty(ptyId),
        true
      )
    }
    this.ptyLivenessVerdictByPtyId.delete(ptyId)
    this.stopRequestedPtyIds.delete(ptyId)
    if (options.awaitsRegistration !== false) {
      // Why: surface absence cannot distinguish an in-flight admission from a completed headless lifecycle.
      const pending = this.pendingPtyRegistrationIncarnations.get(ptyId)
      if (pending && (pending.incarnationId === null || pending.incarnationId === incarnationId)) {
        pending.incarnationId = incarnationId ?? null
      } else {
        this.pendingPtyRegistrationIncarnations.set(ptyId, {
          incarnationId: incarnationId ?? null,
          exitedIncarnations: new Set()
        })
      }
    }
    this.mainDaemonAttachments.markSpawnPublished(ptyId)
    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    const newIncarnation =
      incarnationId !== undefined && pty !== null && pty.incarnationId !== incarnationId
    if (pty) {
      if (incarnationId) {
        pty.incarnationId = incarnationId
      }
      pty.connected = true
      pty.disconnectedAt = null
      if (newIncarnation) {
        // a woken agent reuses its pty id; the slept process's exit must not mark the new one ended
        pty.lastExitCode = null
        pty.lastExitCause = null
      }
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      if (newIncarnation) {
        leaf.lastExitCode = null
        leaf.lastExitCause = null
      }
      leaf.connected = true
      leaf.writable = this.graphStatus === 'ready'
      this.adoptPreAllocatedHandle(leaf)
    }
  }
}

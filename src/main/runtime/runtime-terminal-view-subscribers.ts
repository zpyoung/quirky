type RuntimeTerminalViewSubscriberDependencies = {
  notifyPresenceChanged: (ptyId: string) => void
  hasMobileSubscribers: (ptyId: string) => boolean
  /** A live local daemon session main may attach now (no spawn admission in flight). */
  isAttachableLocalSession: (ptyId: string) => boolean
  /** Main already holds this session's screen, so an attach began before this run's tracking. */
  hasMainTerminalState: (ptyId: string) => boolean
  attachProvider: (ptyId: string) => Promise<boolean> | null
}

type PausableRemoteView = { isOutputPaused: () => boolean }

export class RuntimeTerminalViewSubscribers {
  private readonly remoteCounts = new Map<string, number>()
  private readonly pausableRemoteViews = new Map<string, Set<PausableRemoteView>>()
  private readonly rawCounts = new Map<string, number>()
  private readonly providerAttaches = new Map<string, Promise<boolean>>()
  private readonly attachesInFlight = new Set<string>()
  // Endpoint losses per session while main owes it a re-attach; a count so a loss mid-attach is noticed.
  private readonly endpointLosses = new Map<string, number>()
  private readonly attachInventoryWaiters = new Set<string>()
  private readonly spawnPublishedPtys = new Set<string>()

  constructor(private readonly deps: RuntimeTerminalViewSubscriberDependencies) {}

  markSpawnPublished(ptyId: string): void {
    this.spawnPublishedPtys.add(ptyId)
    this.endpointLosses.delete(ptyId)
  }

  resetGeneration(ptyId: string): void {
    this.endpointLosses.delete(ptyId)
    this.attachesInFlight.delete(ptyId)
    this.providerAttaches.delete(ptyId)
    this.attachInventoryWaiters.delete(ptyId)
    this.spawnPublishedPtys.delete(ptyId)
  }

  // Why: exit drops subscribers only; attach/publish state survives until the respawn advances the generation.
  clearSubscribers(ptyId: string): void {
    this.remoteCounts.delete(ptyId)
    this.pausableRemoteViews.delete(ptyId)
    this.rawCounts.delete(ptyId)
  }

  registerRemote(ptyId: string, isOutputPaused?: () => boolean): () => void {
    this.remoteCounts.set(ptyId, (this.remoteCounts.get(ptyId) ?? 0) + 1)
    const view = isOutputPaused ? { isOutputPaused } : null
    if (view) {
      const views = this.pausableRemoteViews.get(ptyId) ?? new Set()
      views.add(view)
      this.pausableRemoteViews.set(ptyId, views)
    }
    this.ensureProviderAttach(ptyId)
    this.deps.notifyPresenceChanged(ptyId)
    return this.releaseOnce(() => {
      this.decrement(this.remoteCounts, ptyId)
      const views = this.pausableRemoteViews.get(ptyId)
      if (view && views?.delete(view) && views.size === 0) {
        this.pausableRemoteViews.delete(ptyId)
      }
      this.deps.notifyPresenceChanged(ptyId)
    })
  }

  registerRaw(ptyId: string): () => void {
    this.rawCounts.set(ptyId, (this.rawCounts.get(ptyId) ?? 0) + 1)
    this.deps.notifyPresenceChanged(ptyId)
    return this.releaseOnce(() => {
      this.decrement(this.rawCounts, ptyId)
      this.deps.notifyPresenceChanged(ptyId)
    })
  }

  hasRaw(ptyId: string): boolean {
    return (this.rawCounts.get(ptyId) ?? 0) > 0 || this.hasRemote(ptyId)
  }

  hasRemote(ptyId: string): boolean {
    return (this.remoteCounts.get(ptyId) ?? 0) > 0 || this.deps.hasMobileSubscribers(ptyId)
  }

  /** A remote view that will receive output now; a paused one drops it, so cannot answer its queries. */
  hasRemoteReceivingOutput(ptyId: string): boolean {
    return this.remoteReceivingOutputCount(ptyId) > 0
  }

  /** Mobile subscribers count once: callers only distinguish none, one, or several. */
  remoteReceivingOutputCount(ptyId: string): number {
    let paused = 0
    for (const view of this.pausableRemoteViews.get(ptyId) ?? []) {
      if (view.isOutputPaused()) {
        paused += 1
      }
    }
    const mobile = this.deps.hasMobileSubscribers(ptyId) ? 1 : 0
    return (this.remoteCounts.get(ptyId) ?? 0) - paused + mobile
  }

  isKnownUnattachedLocal(ptyId: string): boolean {
    return (
      !this.spawnPublishedPtys.has(ptyId) &&
      this.deps.isAttachableLocalSession(ptyId) &&
      !this.deps.hasMainTerminalState(ptyId)
    )
  }

  /** The daemon dropped this run's attachment, so main re-attaches like at adoption; a mounted pane alone would leave background sessions silent. */
  noteEndpointLoss(ptyId: string): void {
    this.endpointLosses.set(ptyId, (this.endpointLosses.get(ptyId) ?? 0) + 1)
    this.spawnPublishedPtys.delete(ptyId)
    if (!this.attachesInFlight.has(ptyId)) {
      this.providerAttaches.delete(ptyId)
    }
    this.ensureProviderAttach(ptyId)
  }

  /** Main's re-attach after an endpoint loss, while in flight; input waits on it instead of being refused. */
  pendingReattach(ptyId: string): Promise<boolean> | undefined {
    return this.endpointLosses.has(ptyId) ? this.providerAttaches.get(ptyId) : undefined
  }

  // A lost session needs its stream back even though main still holds its screen.
  private isAttachOwed(ptyId: string): boolean {
    return this.endpointLosses.has(ptyId)
      ? this.deps.isAttachableLocalSession(ptyId)
      : this.isKnownUnattachedLocal(ptyId)
  }

  hasPendingProviderAttach(ptyId: string): boolean {
    return this.providerAttaches.has(ptyId)
  }

  attachInventoryWaiterIds(): string[] {
    return [...this.attachInventoryWaiters]
  }

  reconcileProviderAttach(ptyId: string): void {
    if (!this.hasRemote(ptyId)) {
      return
    }
    const pending = this.providerAttaches.get(ptyId)
    if (!pending) {
      this.ensureProviderAttach(ptyId)
      return
    }
    if (this.attachInventoryWaiters.has(ptyId)) {
      return
    }
    this.attachInventoryWaiters.add(ptyId)
    void pending.then((attached) => {
      this.attachInventoryWaiters.delete(ptyId)
      if (attached || !this.hasRemote(ptyId)) {
        return
      }
      if (this.providerAttaches.get(ptyId) === pending) {
        this.providerAttaches.delete(ptyId)
      }
      this.ensureProviderAttach(ptyId)
    })
  }

  private ensureProviderAttach(ptyId: string): void {
    if (this.providerAttaches.has(ptyId) || !this.isAttachOwed(ptyId)) {
      return
    }
    const lossCount = this.endpointLosses.get(ptyId)
    let attempt: Promise<boolean> | null
    try {
      attempt = this.deps.attachProvider(ptyId)
    } catch {
      attempt = Promise.resolve(false)
    }
    if (!attempt) {
      return
    }
    const guardedAttempt = Promise.resolve(attempt).catch(() => false)
    this.providerAttaches.set(ptyId, guardedAttempt)
    this.attachesInFlight.add(ptyId)
    void guardedAttempt.then((attached) => {
      if (this.providerAttaches.get(ptyId) !== guardedAttempt) {
        return
      }
      this.attachesInFlight.delete(ptyId)
      if (this.endpointLosses.get(ptyId) !== lossCount) {
        // A loss during the attempt can undo the attach it made.
        this.providerAttaches.delete(ptyId)
        this.ensureProviderAttach(ptyId)
        return
      }
      if (attached) {
        this.endpointLosses.delete(ptyId)
      } else {
        this.providerAttaches.delete(ptyId)
      }
    })
  }

  private decrement(counts: Map<string, number>, ptyId: string): void {
    const next = (counts.get(ptyId) ?? 1) - 1
    if (next <= 0) {
      counts.delete(ptyId)
    } else {
      counts.set(ptyId, next)
    }
  }

  private releaseOnce(release: () => void): () => void {
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      release()
    }
  }
}

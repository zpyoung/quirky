/** What the documents under docs/ promise. */
export const DOCUMENTED_LIMITS = {
  /** How often a Heimdall watcher resynchronizes fully, whatever its tier. */
  watcherFullResyncMs: null,
  /** How often the holder of a workspace lease renews it. */
  workspaceLeaseRenewalMs: null,
  /** How long an idle worker is left alone before its watcher raises a stall. */
  idleWorkerGraceMs: null,
  /** How often a check whose evidence went stale is issued again before it counts as not landed. */
  staleCheckReissues: null,
  /** The most nodes one session of a lane runs. */
  laneNodesPerSession: null,
  /** The largest report file a role may write. */
  roleReportBytes: null,
  /** The largest intervention file an owner may write. */
  ownerInterventionBytes: null,
  /** The largest state envelope in an owner's brief. */
  ownerBriefBytes: null,
  /** How long shutdown waits for active operations while it keeps their leases. */
  shutdownDrainMs: null,
  /** How long a delivery to a bot stays leased. */
  botDeliveryLeaseMs: null,
  /** How long a Workstream scope stays leased. */
  workstreamScopeLeaseMs: null,
  /** How long an Issue step may stay in reconciling before it asks for attention. */
  issueReconcilingAttentionMs: null,
  /** How long a plugin's job stays leased. */
  pluginJobLeaseMs: null,
  /** How long a program has to answer when its version is read. */
  versionAnswerMs: null,
  /** How long a local build may run. */
  localBuildMs: null,
  /** How long a reloaded window has to report the new revision. */
  windowReloadAnswerMs: null
}

/** The delay before the next pulse of a watcher in this tier, or null when it never runs again. */
export function pulseDelayMs(tier: 'rapid' | 'active' | 'idle' | 'stopped'): number | null {
  throw new Error(`not written yet: ${tier}`)
}

/** The extra delay after this many consecutive errors. The first error is 1. It doubles each time. */
export function errorBackoffMs(consecutiveErrors: number): number {
  throw new Error(`not written yet: ${consecutiveErrors}`)
}

/** The implementer cap a watcher really uses. `requested` is undefined when nobody chose one. */
export function effectiveConcurrency(
  requested: number | undefined,
  workspace: 'repo' | 'worktree' | 'folder'
): number {
  throw new Error(`not written yet: ${requested} ${workspace}`)
}

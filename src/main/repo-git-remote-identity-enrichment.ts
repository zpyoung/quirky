import {
  getRepoExecutionHostId,
  isUnresolvedOwnerHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  parseExecutionHostId,
  type ExecutionHostId
} from '../shared/execution-host'
import type { Repo } from '../shared/repo-types'
import type { RepoHostTarget } from '../shared/repo-host-identity'
import { githubAvatarIcon, type RepoIcon } from '../shared/repo-icon'
import { isUnresolvedSshHostAlias } from '../shared/git-remote-host-alias'
import { getProjectProviderIdentity } from '../shared/project-host-setup-projection'
import { structuralValuesEqual } from '../shared/structural-value-equality'
import { getStoredRepoExecutionHostId } from './repo-execution-host'
import { probeGitRemoteIdentity, type GitRemoteIdentityProbe } from './repo-git-remote-identity'

const NO_IDENTITY_RETRY_TTL_MS = 5 * 60 * 1000
// Why 6h: a resolved identity only changes when a remote is added or the project is renamed or
// transferred, so this trades a `git remote -v` per repo per quarter-day for identity gates that
// stop being frozen for the life of the repo record.
const RESOLVED_IDENTITY_REFRESH_TTL_MS = 6 * 60 * 60 * 1000
// Why: the deadline map is per-process, so a restart would otherwise make every resolved repo due
// at once, on the first list call — the worst moment to spawn a subprocess per repo.
const RESOLVED_IDENTITY_REFRESH_STARTUP_DELAY_MS = 5 * 60 * 1000
// Why: refreshes are speculative, so a large repo list drains across sweeps instead of stalling one
// list call behind N sequential probes (each an SSH round trip for off-host repos).
const MAX_IDENTITY_REFRESHES_PER_SWEEP = 4

type ProbeUpdates = Pick<Partial<Repo>, 'gitRemoteIdentity' | 'repoIcon' | 'repositoryHomepages'>

type RepoIdentityStore = {
  getRepos(): Repo[]
  getRepo?(id: string, hostId?: ExecutionHostId): Repo | undefined
  updateRepo(target: RepoHostTarget, updates: ProbeUpdates): Repo | null
}

type EnrichmentOptions = {
  onChanged?: () => void
}

type InFlightProbe = {
  controller: AbortController
  promise: Promise<boolean>
}

const inFlightProbesByLocation = new Map<string, InFlightProbe>()
const probeRetryAfterByLocation = new Map<string, number>()
// Why a set rather than the current caller's callback: coalesced sweeps come from different call
// sites (the list IPC handlers and the runtime RPC, which also drops a resolved-worktree cache), so
// the pass that lands a change has to notify every caller still waiting on it. Callers MUST pass a
// stable callback reference — the set dedupes by function identity, so a fresh closure per call
// would grow it (and multiply the broadcast) for the length of a sweep chain that never quiesces.
const pendingChangeListeners = new Set<() => void>()
let sweepInFlight: Promise<void> | null = null
let rerunRequested = false

// Keyed on the resolved host, not the raw field: two rows at the same path on different hosts are
// different locations, and collapsing them shares one probe (and one abort) across both.
function getRepoLocationKey(repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.path}`
}

// A peer's nested SSH targets belong to its dispatch table, never this client's, so a `runtime:`
// row that names one has no host here to probe. A `runtime:` stamp on its own is how a paired
// client addresses files registered in *this* process (`getStoredRepoExecutionHostId`), so that row
// keeps the local probe it has always had — dropping it leaves its identity permanently pending.
function getRepoProbeHostId(repo: Repo): ExecutionHostId | null {
  if (
    repo.executionHostId != null &&
    (!parseExecutionHostId(repo.executionHostId) || isUnresolvedOwnerHostId(repo.executionHostId))
  ) {
    return null
  }
  const hostId = getStoredRepoExecutionHostId(repo)
  return hostId === LOCAL_EXECUTION_HOST_ID && normalizeHostPart(repo.connectionId) ? null : hostId
}

function getCurrentRepo(store: RepoIdentityStore, snapshot: Repo): Repo | undefined {
  const hostId = getRepoExecutionHostId(snapshot)
  const found = store.getRepo?.(snapshot.id, hostId)
  return found && getRepoExecutionHostId(found) === hostId
    ? found
    : store
        .getRepos()
        .find((repo) => repo.id === snapshot.id && getRepoExecutionHostId(repo) === hostId)
}

function isSameProbedRepo(snapshot: Repo, current: Repo | undefined): current is Repo {
  return (
    !!current &&
    current.kind !== 'folder' &&
    current.path === snapshot.path &&
    current.addedAt === snapshot.addedAt &&
    current.executionHostId === snapshot.executionHostId &&
    current.connectionId === snapshot.connectionId
  )
}

function shouldWriteProbedIdentity(current: Repo, probed: Repo['gitRemoteIdentity']): boolean {
  const existing = current.gitRemoteIdentity
  if (!existing) {
    // Why: the no-remote marker is re-derived on every retry; skip the redundant
    // write so repo-list consumers do not churn.
    return !(probed === null && existing === null)
  }
  // Why: a resolved identity is replaced only by a probe that found a genuinely different repo.
  // Failures and no-remote answers must never clear it — consumers read an absent identity as
  // "unknown" and gate permissively, so losing one is worse than carrying a stale one.
  return !!probed && probed.canonicalKey !== existing.canonicalKey
}

function getAutomaticGitHubIconRefresh(
  current: Repo,
  probed: NonNullable<Repo['gitRemoteIdentity']>
): RepoIcon | undefined {
  if (
    (current.upstream?.owner && current.upstream.repo) ||
    current.repoIcon?.type !== 'image' ||
    current.repoIcon.source !== 'github'
  ) {
    return undefined
  }
  const identity = getProjectProviderIdentity({
    upstream: null,
    repoIcon: undefined,
    gitRemoteIdentity: probed
  })
  if (!identity || (identity.host && isUnresolvedSshHostAlias(identity.host))) {
    return undefined
  }
  const icon = githubAvatarIcon(identity)
  return icon.type === 'image' &&
    current.repoIcon.src === icon.src &&
    current.repoIcon.label === icon.label
    ? undefined
    : icon
}

function writeProbeResult(
  store: RepoIdentityStore,
  snapshot: Repo,
  current: Repo,
  result: Exclude<GitRemoteIdentityProbe, { status: 'unavailable' }>
): boolean {
  const gitRemoteIdentity = result.status === 'resolved' ? result.identity : null
  const repositoryHomepages = result.repositoryHomepages
  const writeIdentity = shouldWriteProbedIdentity(current, gitRemoteIdentity)
  const repoIcon = gitRemoteIdentity
    ? getAutomaticGitHubIconRefresh(current, gitRemoteIdentity)
    : undefined
  const writeHomepages =
    !structuralValuesEqual(current.repositoryHomepages, repositoryHomepages) &&
    structuralValuesEqual(current.repositoryHomepages, snapshot.repositoryHomepages)
  if (!writeIdentity && !repoIcon && !writeHomepages) {
    return false
  }
  // A runtime-stamped row probed natively is still only addressable under its own stamp.
  return !!store.updateRepo(snapshot, {
    ...(writeIdentity ? { gitRemoteIdentity } : {}),
    ...(repoIcon ? { repoIcon } : {}),
    ...(writeHomepages ? { repositoryHomepages } : {})
  })
}

async function enrichRepoGitRemoteIdentity(store: RepoIdentityStore, repo: Repo): Promise<boolean> {
  const hostId = getRepoProbeHostId(repo)
  // No probe and no deadline: the next sweep after the move picks it up.
  if (!hostId) {
    return false
  }
  const locationKey = getRepoLocationKey(repo)
  const retryAfter = probeRetryAfterByLocation.get(locationKey) ?? 0
  if (retryAfter > Date.now()) {
    return false
  }
  const inFlight = inFlightProbesByLocation.get(locationKey)
  if (inFlight) {
    return inFlight.promise
  }
  const controller = new AbortController()
  const promise = (async () => {
    const result = await probeGitRemoteIdentity(repo.path, hostId, {
      signal: controller.signal
    })
    // Why the signal and not a catch: probeGitRemoteIdentity swallows the AbortError and RESOLVES
    // `unavailable`, so a retired probe would otherwise re-seed a deadline for a location that no
    // longer has a repo. Do not simplify this into a rejection path.
    if (controller.signal.aborted) {
      return false
    }

    const current = getCurrentRepo(store, repo)
    if (!isSameProbedRepo(repo, current)) {
      return false
    }
    // A concurrent identity change can leave the homepage field untouched. Discard the entire
    // result so old remotes cannot populate it, and don't defer a fresh probe for six hours.
    if (!structuralValuesEqual(current.gitRemoteIdentity, repo.gitRemoteIdentity)) {
      probeRetryAfterByLocation.set(locationKey, Date.now() + NO_IDENTITY_RETRY_TTL_MS)
      return false
    }

    const resolved =
      result.status === 'resolved' ||
      (current.gitRemoteIdentity &&
        (result.status === 'no-remote' || current.repositoryHomepages !== undefined))
    probeRetryAfterByLocation.set(
      locationKey,
      Date.now() + (resolved ? RESOLVED_IDENTITY_REFRESH_TTL_MS : NO_IDENTITY_RETRY_TTL_MS)
    )
    return result.status !== 'unavailable' && writeProbeResult(store, repo, current, result)
  })().finally(() => {
    // Why compare the controller: retirement may already have replaced this location's entry, and
    // only the probe that owns the current one may clear it.
    if (inFlightProbesByLocation.get(locationKey)?.controller === controller) {
      inFlightProbesByLocation.delete(locationKey)
    }
  })
  inFlightProbesByLocation.set(locationKey, { controller, promise })
  return promise
}

function isIdentityRefreshDue(repo: Repo, now: number): boolean {
  const locationKey = getRepoLocationKey(repo)
  const dueAt = probeRetryAfterByLocation.get(locationKey)
  if (dueAt === undefined) {
    if (repo.repositoryHomepages === undefined) {
      return true
    }
    probeRetryAfterByLocation.set(locationKey, now + RESOLVED_IDENTITY_REFRESH_STARTUP_DELAY_MS)
    return false
  }
  return dueAt <= now
}

/**
 * Drop deadlines and abort probes for locations no longer backed by a repo, so removed repos and
 * retired SSH hosts do not accumulate — or keep a git child alive — for the life of the process.
 */
function retireRemovedLocations(allRepos: Repo[]): void {
  const liveKeys = new Set(
    allRepos.filter((repo) => repo.kind !== 'folder').map(getRepoLocationKey)
  )
  for (const locationKey of probeRetryAfterByLocation.keys()) {
    if (!liveKeys.has(locationKey)) {
      probeRetryAfterByLocation.delete(locationKey)
    }
  }
  for (const [locationKey, entry] of inFlightProbesByLocation) {
    // Why drop it here rather than leave it to the probe's own `.finally`: a probe that never
    // settles would keep both the entry and its child alive, and re-poison this location if the
    // same repo is added back.
    if (!liveKeys.has(locationKey)) {
      entry.controller.abort()
      inFlightProbesByLocation.delete(locationKey)
    }
  }
}

function selectEnrichmentCandidates(store: RepoIdentityStore): Repo[] {
  const now = Date.now()
  const repos = store
    .getRepos()
    .filter((repo) => repo.kind !== 'folder' && getRepoProbeHostId(repo) !== null)
  // Why: the settled `null` marker stays a candidate on purpose — a repo that
  // gains a remote later must still resolve. Do not tighten this to
  // `=== undefined`; the retry TTL already bounds the cost and `writeProbeResult`
  // skips the redundant rewrite.
  const candidates = repos.filter((repo) => !repo.gitRemoteIdentity)
  // Why re-probe at all: an identity resolved once is otherwise frozen for the life of the repo
  // record, so a later `git remote add upstream` or a project rename/transfer keeps misjudging
  // identity gates against the path the repo had when it was added.
  let refreshes = 0
  for (const repo of repos) {
    if (refreshes >= MAX_IDENTITY_REFRESHES_PER_SWEEP) {
      break
    }
    if (repo.gitRemoteIdentity && isIdentityRefreshDue(repo, now)) {
      candidates.push(repo)
      refreshes += 1
    }
  }
  return candidates
}

async function enrichMissingRepoGitRemoteIdentitiesInBackground(
  store: RepoIdentityStore
): Promise<void> {
  const candidates = selectEnrichmentCandidates(store)
  let changed = false
  for (const repo of candidates) {
    // Why: enrichment runs later; capture the location we probed so a mutable
    // store cannot make the stale-write guard compare against changed fields.
    if (await enrichRepoGitRemoteIdentity(store, { ...repo })) {
      changed = true
    }
  }
  if (changed) {
    for (const listener of pendingChangeListeners) {
      listener()
    }
  }
}

export function enrichMissingRepoGitRemoteIdentities(
  store: RepoIdentityStore,
  options: EnrichmentOptions = {}
): void {
  // Why outside the in-flight guard: retirement is exactly what a stuck sweep needs, and
  // `getRepos()` builds its list synchronously from in-memory state, so a repo is never
  // transiently absent and cannot lose its startup delay or backoff. The try/catch keeps the
  // no-throw contract this fire-and-forget entry point had when retirement ran inside the pass.
  try {
    retireRemovedLocations(store.getRepos())
  } catch (error: unknown) {
    console.error('[repo-identity] Failed to retire removed repo locations:', error)
  }
  if (options.onChanged) {
    pendingChangeListeners.add(options.onChanged)
  }
  if (sweepInFlight) {
    // Why: the sweep probes candidates sequentially, so one fresh pass per list IPC piles up behind
    // a slow probe — queue a single follow-up instead, which still picks up repos added mid-pass.
    rerunRequested = true
    return
  }
  sweepInFlight = enrichMissingRepoGitRemoteIdentitiesInBackground(store)
    .catch((error: unknown) => {
      console.error('[repo-identity] Failed to enrich git remote identities:', error)
    })
    .finally(() => {
      sweepInFlight = null
      if (rerunRequested) {
        rerunRequested = false
        enrichMissingRepoGitRemoteIdentities(store)
      } else {
        // Why clear only once the chain quiesces: dropping listeners earlier would leave a
        // coalesced caller unnotified by the follow-up pass its own call queued.
        pendingChangeListeners.clear()
      }
    })
}

export async function flushRepoGitRemoteIdentityEnrichmentForTests(): Promise<void> {
  // A queued rerun replaces sweepInFlight when the current pass settles.
  while (sweepInFlight) {
    await sweepInFlight
  }
  await Promise.all([...inFlightProbesByLocation.values()].map((entry) => entry.promise))
}

export function resetRepoGitRemoteIdentityEnrichmentForTests(): void {
  for (const entry of inFlightProbesByLocation.values()) {
    entry.controller.abort()
  }
  inFlightProbesByLocation.clear()
  probeRetryAfterByLocation.clear()
  pendingChangeListeners.clear()
  sweepInFlight = null
  rerunRequested = false
}

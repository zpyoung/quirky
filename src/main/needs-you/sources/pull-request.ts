import { holdKeyOf, parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import type { InboxItemInput, InboxItemKind } from '../../../shared/avatar/avatar-types'
import { getRepoExecutionHostId, getRepoRoutingConnectionId } from '../../../shared/execution-host'
import { getGitHubPRCacheKeyCandidates } from '../../../shared/github/github-cache-key'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../shared/github/pull-request-refresh-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { NeedsYouItem } from '../../../shared/needs-you/needs-you-types'
import type { Repo } from '../../../shared/repo-types'
import { isGitHubPRSuppressed } from '../../../shared/worktree/github-pr-suppression'
import type { Worktree } from '../../../shared/worktree/types'
import { isAvatarPresent } from '../../avatar/avatar-offer'
import type { EndedPullRequest } from '../../fork-ask-question-tool/ask-pull-request-settlement'
import { describeItemOrigin } from './item-origin'
import { stamped, type NeedsYouLedgerReader } from './ledger-port'

/** The host's persisted GitHub PR cache, as `cache:setGitHub` writes it. */
export type PullRequestCache = Readonly<
  Record<string, { data: PRInfo | null; fetchedAt: number } | undefined>
>

export type PullRequestSourceDeps = {
  ledger: NeedsYouLedgerReader
  /** The git worktrees this host knows, each with the branch its PR is cached under. */
  listWorktrees: () => Promise<
    readonly Pick<
      Worktree,
      'id' | 'repoId' | 'branch' | 'linkedPR' | 'suppressedGitHubPR' | 'hostId'
    >[]
  >
  readRepos: () => readonly Pick<
    Repo,
    'id' | 'path' | 'displayName' | 'kind' | 'connectionId' | 'executionHostId'
  >[]
  now: () => number
  /** Told of every pull request the cache holds as merged. */
  onPullRequestMerged?: (ended: EndedPullRequest) => void
  /** True when a confirmed avatar rule could apply; a merge wakes the avatar for follow-up only then. */
  couldApplyAvatarRule?: () => boolean
}

type PullRequestKind = Extract<InboxItemKind, 'ci-failing' | 'pr-ready' | 'pr-merged'>

const PULL_REQUEST_KINDS: readonly InboxItemKind[] = ['ci-failing', 'pr-ready', 'pr-merged']

type PullRequestFacts = {
  failing: boolean
  ready: boolean
  merged: boolean
  headSha: string | undefined
  accountBlocker: string | undefined
}

/** True the first time a fact holds, unless it held when last seen; a fact never seen holds only for a PR you have not cleared. */
function isNewlyTrue(before: boolean | undefined, dismissedSinceRestart: () => boolean): boolean {
  return before === undefined ? !dismissedSinceRestart() : !before
}

function factsOf(pr: PRInfo): PullRequestFacts {
  const live = pr.state === 'open' || pr.state === 'draft'
  return {
    headSha: pr.headSha,
    failing: live && pr.checksStatus === 'failure',
    accountBlocker:
      live && pr.checksStatus === 'failure' ? (pr.checksAccountBlocker ?? undefined) : undefined,
    ready:
      pr.state === 'open' &&
      pr.checksStatus === 'success' &&
      pr.mergeable === 'MERGEABLE' &&
      pr.reviewDecision !== 'CHANGES_REQUESTED' &&
      pr.reviewDecision !== 'REVIEW_REQUIRED',
    merged: pr.state === 'merged'
  }
}

const TITLES: Record<PullRequestKind, (pr: PRInfo) => string> = {
  'ci-failing': (pr) => `Checks failing on #${pr.number}`,
  'pr-ready': (pr) => `Checks passed on #${pr.number}`,
  'pr-merged': (pr) => `#${pr.number} was merged`
}

function pullRequestInput(
  kind: PullRequestKind,
  repoKey: string,
  worktree: Pick<Worktree, 'id' | 'repoId'>,
  branch: string,
  pr: PRInfo
): InboxItemInput {
  const accountBlocker = kind === 'ci-failing' ? factsOf(pr).accountBlocker : undefined
  const title = accountBlocker
    ? `GitHub payment or spending limit blocks #${pr.number}`
    : TITLES[kind](pr)
  const reviewNotice =
    kind === 'pr-ready'
      ? "Agent reviews aren't checked here. Read the review before merging."
      : null
  return {
    kind,
    source: {
      kind: 'pull-request',
      id: String(pr.number),
      repoId: worktree.repoId,
      worktreeId: worktree.id
    },
    originalText: [`${title}: ${pr.title}`, accountBlocker, reviewNotice]
      .filter(Boolean)
      .join('\n'),
    floor: null,
    blocked: Boolean(accountBlocker),
    informational: !accountBlocker,
    holdKey: holdKeyOf({ kind, repoKey, branch, prNumber: pr.number }),
    directNotice: null,
    origin: describeItemOrigin({ worktreeId: worktree.id }),
    title,
    context: [accountBlocker, pr.title, reviewNotice, pr.url].filter(Boolean).join('\n')
  }
}

function lastSeenKey(repoKey: string, branch: string, prNumber: number): string {
  return `${repoKey}::${branch}:${prNumber}`
}

function branchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/** An incomplete refresh cannot disprove a confirmed account blocker for the same PR head. */
function retainAccountBlocker(pr: PRInfo, known: PRInfo | null | undefined): PRInfo {
  if (
    known?.checksAccountBlocker &&
    known.url === pr.url &&
    known.headSha &&
    known.headSha === pr.headSha &&
    pr.checksAccountBlocker === undefined &&
    (pr.state === 'open' || pr.state === 'draft') &&
    (pr.checksStatus === 'failure' ||
      (pr.checksStatus === 'neutral' && pr.checksSummary === undefined))
  ) {
    return { ...pr, checksStatus: 'failure', checksAccountBlocker: known.checksAccountBlocker }
  }
  return pr
}

function latestPullRequest(
  entries: readonly { data: PRInfo | null; fetchedAt: number }[]
): PRInfo | null {
  return entries
    .toSorted((a, b) => a.fetchedAt - b.fetchedAt)
    .reduce<PRInfo | null>(
      (known, entry) => (entry.data ? retainAccountBlocker(entry.data, known) : null),
      null
    )
}

/**
 * Updates from the PRs of this host's git worktrees: checks failing, checks passed, and merged.
 * Both persisted window caches and host refresh outcomes feed the same facts. Outstanding updates
 * can be rechecked through the shared refresh queue without a visible PR sidebar. Folders have no PR.
 *
 * A failing PR keeps its one item across pushes and ends with `checks-green` once checks pass.
 * Merged is announced only when a PR is seen turning merged, so a cache full of old merges does not
 * flood the list at startup.
 */
export class PullRequestSource {
  private readonly lastSeen = new Map<string, PullRequestFacts>()
  private cache: PullRequestCache = {}
  private candidates = new Map<string, GitHubPRRefreshCandidate>()
  private readonly lastRefreshed = new Map<string, number>()
  private pending: PullRequestCache | null = null
  private running: Promise<void> | null = null

  constructor(private readonly deps: PullRequestSourceDeps) {}

  /** Reconciles newer cache entries, retaining facts when another window sends an older snapshot. */
  observe(cache: PullRequestCache): Promise<void> {
    const next = { ...this.cache }
    for (const [key, entry] of Object.entries(cache)) {
      const previous = next[key]
      if (!entry || (previous && previous.fetchedAt > entry.fetchedAt)) {
        continue
      }
      if (previous?.data?.state === 'merged' && previous.data.url === entry.data?.url) {
        continue
      }
      const pr = entry.data
      const known = pr
        ? latestPullRequest(
            Object.values(next)
              .filter((candidate) => candidate !== undefined)
              .filter(
                (candidate) =>
                  candidate.data?.url === pr.url &&
                  candidate.data.headSha === pr.headSha &&
                  candidate.fetchedAt <= entry.fetchedAt
              )
          )
        : null
      next[key] = pr ? { ...entry, data: retainAccountBlocker(pr, known) } : entry
    }
    this.cache = next
    this.pending = next
    this.running ??= this.drain().finally(() => {
      this.running = null
    })
    return this.running
  }

  /** Accepts host results, including avatar merges, without waiting for a window to persist them. */
  observeOutcome(candidate: GitHubPRRefreshCandidate, outcome: PRRefreshOutcome): Promise<void> {
    if (outcome.kind === 'upstream-error') {
      return Promise.resolve()
    }
    const owner = {
      connectionId: candidate.connectionId,
      executionHostId: getRepoExecutionHostId(candidate)
    }
    const repo = this.deps
      .readRepos()
      .find(
        (entry) =>
          entry.id === candidate.repoId &&
          entry.path === candidate.repoPath &&
          getRepoRoutingConnectionId(entry) === getRepoRoutingConnectionId(owner) &&
          getRepoExecutionHostId(entry) === owner.executionHostId
      )
    if (!repo) {
      return Promise.resolve()
    }
    const key = getGitHubPRCacheKeyCandidates(repo, branchName(candidate.branch))[0]
    return this.observe({
      [key]: { data: outcome.kind === 'found' ? outcome.pr : null, fetchedAt: outcome.fetchedAt }
    })
  }

  /** Rechecks a bounded, rotating set of outstanding PR updates; the caller owns pacing and routing. */
  refresh(enqueue: (candidate: GitHubPRRefreshCandidate) => void): void {
    const worktrees = new Set(
      this.deps
        .ledger()
        ?.snapshot()
        .filter((item) => item.kind === 'pr-ready' || item.kind === 'ci-failing')
        .map((item) => item.source.worktreeId)
    )
    const candidates = [...this.candidates.values()]
      .filter((candidate) => worktrees.has(candidate.worktreeId))
      .sort(
        (a, b) =>
          (this.lastRefreshed.get(a.cacheKey) ?? 0) - (this.lastRefreshed.get(b.cacheKey) ?? 0)
      )
      .slice(0, 3)
    for (const candidate of candidates) {
      enqueue(candidate)
      this.lastRefreshed.set(candidate.cacheKey, this.deps.now())
    }
  }

  private async drain(): Promise<void> {
    for (let cache = this.pending; cache !== null; cache = this.pending) {
      this.pending = null
      try {
        await this.reconcile(cache)
      } catch (error) {
        console.warn('[needs-you] could not read pull request updates', error)
      }
    }
  }

  private async reconcile(cache: PullRequestCache): Promise<void> {
    const ledger = this.deps.ledger()
    if (!ledger) {
      return
    }
    const worktrees = await this.deps.listWorktrees()
    const repos = this.deps.readRepos()
    const open = new Map<string, NeedsYouItem>()
    for (const item of ledger.snapshot()) {
      if (PULL_REQUEST_KINDS.includes(item.kind)) {
        open.set(item.holdKey, item)
      }
    }
    const current = new Set<string>()
    const candidates = new Map<string, GitHubPRRefreshCandidate>()
    const activeCacheKeys = new Set<string>()
    const ended = new Map<string, EndedPullRequest>()
    const recent = ledger.recent(this.deps.now())
    const dismissed = (holdKey: string): boolean =>
      recent.some((item) => item.holdKey === holdKey && item.resolution?.by === 'you')
    const end = (holdKey: string, reason: 'checks-green' | 'source-gone' | 'withdrawn'): void => {
      ledger.resolve(holdKey, stamped({ by: 'source', reason }, this.deps.now))
    }

    for (const worktree of worktrees) {
      const repoRows = repos.filter((repo) => repo.id === worktree.repoId)
      const repo = worktree.hostId
        ? repoRows.find((row) => getRepoExecutionHostId(row) === worktree.hostId)
        : repoRows.length === 1
          ? repoRows[0]
          : undefined
      const branch = branchName(worktree.branch)
      if (repo && branch) {
        for (const key of getGitHubPRCacheKeyCandidates(repo, branch)) {
          activeCacheKeys.add(key)
        }
      }
      const pr = repo && branch ? this.cachedPullRequest(cache, repo, branch, worktree) : null
      if (!repo || repo.kind === 'folder' || !pr) {
        continue
      }
      // a cached close may predate a reopen, so only a merge is final enough to read from the cache
      if (pr.state === 'merged') {
        ended.set(`${repo.id}#${pr.number}`, {
          repoId: repo.id,
          number: pr.number,
          outcome: 'merged',
          fetchedAt: this.deps.now()
        })
      }
      if (pr.state === 'open' || pr.state === 'draft') {
        const cacheKey = getGitHubPRCacheKeyCandidates(repo, branch)[0]
        candidates.set(cacheKey, {
          repoId: repo.id,
          repoPath: repo.path,
          repoKind: 'git',
          branch,
          cacheKey,
          worktreeId: worktree.id,
          linkedPRNumber: pr.number,
          linkedPRUrl: pr.url,
          connectionId: getRepoRoutingConnectionId(repo),
          executionHostId: repo.executionHostId ?? null
        })
      }
      const prKey = lastSeenKey(repo.id, branch, pr.number)
      const before = this.lastSeen.get(prKey)
      const facts = factsOf(pr)
      this.lastSeen.set(prKey, facts)
      const track = (kind: PullRequestKind): string => {
        const holdKey = holdKeyOf({ kind, repoKey: repo.id, branch, prNumber: pr.number })
        current.add(holdKey)
        return holdKey
      }
      const raise = (kind: PullRequestKind): void =>
        void ledger.record(pullRequestInput(kind, repo.id, worktree, branch, pr))

      const ci = track('ci-failing')
      if (facts.failing) {
        // clearing a code failure must not hide a later account blocker
        const existing = open.get(ci)
        const input = pullRequestInput('ci-failing', repo.id, worktree, branch, pr)
        const fresh = existing
          ? before?.headSha !== facts.headSha ||
            existing.blocked !== input.blocked ||
            existing.title !== input.title ||
            existing.context !== input.context ||
            existing.originalText !== input.originalText
          : isNewlyTrue(before?.failing, () => dismissed(ci)) ||
            (Boolean(facts.accountBlocker) && facts.accountBlocker !== before?.accountBlocker)
        if (fresh) {
          ledger.record(input)
        }
      } else if (open.has(ci) && pr.checksStatus === 'success') {
        end(ci, 'checks-green')
      } else if (open.has(ci) && pr.state !== 'open' && pr.state !== 'draft') {
        end(ci, 'source-gone')
      } else if (open.get(ci)?.blocked && !facts.accountBlocker) {
        end(ci, 'withdrawn')
      }

      const ready = track('pr-ready')
      if (facts.ready) {
        const existing = open.get(ready)
        const input = pullRequestInput('pr-ready', repo.id, worktree, branch, pr)
        const changed = existing
          ? existing.title !== input.title ||
            existing.context !== input.context ||
            existing.originalText !== input.originalText
          : isNewlyTrue(before?.ready, () => dismissed(ready))
        if (changed) {
          ledger.record(input)
        }
      } else if (open.has(ready)) {
        end(ready, 'withdrawn')
      }

      const merged = track('pr-merged')
      if (
        facts.merged &&
        (before?.merged === false || open.has(ready) || open.has(ci)) &&
        !open.has(merged)
      ) {
        raise('pr-merged')
        if (isAvatarPresent() && this.deps.couldApplyAvatarRule?.() === true) {
          const mergedInput = pullRequestInput('pr-merged', repo.id, worktree, branch, pr)
          ledger.record({
            ...mergedInput,
            kind: 'finished',
            informational: false,
            holdKey: `avatar-follow-up:${mergedInput.holdKey}`,
            originalText: [
              mergedInput.originalText,
              `Repository: ${repo.displayName ?? repo.path}`,
              pr.url,
              'Apply your confirmed standing rules to this merge. If no confirmed rule calls for follow-up, or you have already handled this merge, do nothing and say nothing. Otherwise follow through on the required work, or tell the user why you cannot.'
            ].join('\n')
          })
        }
      }
    }

    this.candidates = candidates
    this.cache = Object.fromEntries(
      Object.entries(this.cache).filter(([key]) => activeCacheKeys.has(key))
    )
    for (const key of this.lastRefreshed.keys()) {
      if (!candidates.has(key)) {
        this.lastRefreshed.delete(key)
      }
    }
    for (const holdKey of open.keys()) {
      if (!current.has(holdKey)) {
        // the worktree or its PR left the cache, so the update has nothing left to point at
        end(holdKey, 'source-gone')
        this.forgetAnnounced(holdKey)
      }
    }
    for (const pullRequest of ended.values()) {
      this.deps.onPullRequestMerged?.(pullRequest)
    }
  }

  /** You never cleared this update, so it is raised again if its PR returns; `merged` stays, to notice a merge meanwhile. */
  private forgetAnnounced(holdKey: string): void {
    const key = parseHoldKey(holdKey)
    if (key?.kind !== 'ci-failing' && key?.kind !== 'pr-ready') {
      return
    }
    const seen = this.lastSeen.get(lastSeenKey(key.repoKey, key.branch, key.prNumber))
    if (seen) {
      seen[key.kind === 'ci-failing' ? 'failing' : 'ready'] = false
    }
  }

  private cachedPullRequest(
    cache: PullRequestCache,
    repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
    branch: string,
    worktree: Pick<Worktree, 'linkedPR' | 'suppressedGitHubPR'>
  ): PRInfo | null {
    const keys = getGitHubPRCacheKeyCandidates(repo, branch)
    // legacy keys carry no host, so only a local repo may read them
    const lookup =
      getRepoRoutingConnectionId(repo) === null && !repo.executionHostId ? keys : keys.slice(0, 1)
    const entries = lookup.map((key) => cache[key]).filter((entry) => entry != null)
    const latest = latestPullRequest(entries)
    const pr =
      entries.find((entry) => entry.data?.state === 'merged' && entry.data.url === latest?.url)
        ?.data ?? latest
    return pr && !isGitHubPRSuppressed(worktree, pr.number) ? pr : null
  }
}

let hostSource: PullRequestSource | null = null

export function setPullRequestSource(source: PullRequestSource | null): void {
  hostSource = source
}

/** Reads a GitHub cache the host has just stored; a host with no source started does nothing. */
export function observeGitHubCache(cache: PullRequestCache): void {
  void hostSource?.observe(cache)
}

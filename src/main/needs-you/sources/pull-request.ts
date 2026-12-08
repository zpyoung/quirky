import { holdKeyOf } from '../../../shared/avatar/avatar-hold-keys'
import type { InboxItemInput, InboxItemKind } from '../../../shared/avatar/avatar-types'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host'
import { getGitHubPRCacheKeyCandidates } from '../../../shared/github/github-cache-key'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { NeedsYouItem } from '../../../shared/needs-you/needs-you-types'
import type { Repo } from '../../../shared/repo-types'
import { isGitHubPRSuppressed } from '../../../shared/worktree/github-pr-suppression'
import type { Worktree } from '../../../shared/worktree/types'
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
    readonly Pick<Worktree, 'id' | 'repoId' | 'branch' | 'linkedPR' | 'suppressedGitHubPR'>[]
  >
  readRepos: () => readonly Pick<
    Repo,
    'id' | 'path' | 'displayName' | 'connectionId' | 'executionHostId'
  >[]
  now: () => number
}

type PullRequestKind = Extract<InboxItemKind, 'ci-failing' | 'pr-ready' | 'pr-merged'>

const PULL_REQUEST_KINDS: readonly InboxItemKind[] = ['ci-failing', 'pr-ready', 'pr-merged']

type PullRequestFacts = {
  failing: boolean
  ready: boolean
  merged: boolean
  headSha: string | undefined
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
  'pr-ready': (pr) => `#${pr.number} is ready to merge`,
  'pr-merged': (pr) => `#${pr.number} was merged`
}

function pullRequestInput(
  kind: PullRequestKind,
  repoKey: string,
  worktree: Pick<Worktree, 'id' | 'repoId'>,
  branch: string,
  pr: PRInfo
): InboxItemInput {
  const title = TITLES[kind](pr)
  return {
    kind,
    source: {
      kind: 'pull-request',
      id: String(pr.number),
      repoId: worktree.repoId,
      worktreeId: worktree.id
    },
    originalText: `${title}: ${pr.title}`,
    floor: null,
    blocked: false,
    informational: true,
    holdKey: holdKeyOf({ kind, repoKey, branch, prNumber: pr.number }),
    directNotice: null,
    origin: describeItemOrigin({ worktreeId: worktree.id }),
    title,
    context: `${pr.title}\n${pr.url}`
  }
}

function branchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/**
 * Updates from the PRs of this host's git worktrees, read from the persisted GitHub cache each time
 * the window writes it: checks failing, ready to merge, and merged. Polling stays in the window, so
 * a headless host only knows what the cache already holds. Folder workspaces have no PR.
 *
 * A failing PR keeps its one item across pushes and ends with `checks-green` once checks pass.
 * Merged is announced only when a PR is seen turning merged, so a cache full of old merges does not
 * flood the list at startup.
 */
export class PullRequestSource {
  private readonly lastSeen = new Map<string, PullRequestFacts>()
  private pending: PullRequestCache | null = null
  private running: Promise<void> | null = null

  constructor(private readonly deps: PullRequestSourceDeps) {}

  /** Reconciles the ledger with this cache; calls made while one runs are folded into the newest. */
  observe(cache: PullRequestCache): Promise<void> {
    this.pending = cache
    this.running ??= this.drain().finally(() => {
      this.running = null
    })
    return this.running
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
    const repos = new Map(this.deps.readRepos().map((repo) => [repo.id, repo]))
    const open = new Map<string, NeedsYouItem>()
    for (const item of ledger.snapshot()) {
      if (PULL_REQUEST_KINDS.includes(item.kind)) {
        open.set(item.holdKey, item)
      }
    }
    const current = new Set<string>()
    const recent = ledger.recent(this.deps.now())
    const dismissed = (holdKey: string): boolean =>
      recent.some((item) => item.holdKey === holdKey && item.resolution?.by === 'you')
    const end = (holdKey: string, reason: 'checks-green' | 'source-gone' | 'withdrawn'): void => {
      ledger.resolve(holdKey, stamped({ by: 'source', reason }, this.deps.now))
    }

    for (const worktree of worktrees) {
      const repo = repos.get(worktree.repoId)
      const branch = branchName(worktree.branch)
      const pr = repo && branch ? this.cachedPullRequest(cache, repo, branch, worktree) : null
      if (!repo || !pr) {
        continue
      }
      const prKey = `${repo.id}::${branch}:${pr.number}`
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
        // after a restart, a PR you already cleared stays cleared until it turns green and red again
        const fresh = open.has(ci)
          ? before?.headSha !== facts.headSha
          : isNewlyTrue(before?.failing, () => dismissed(ci))
        if (fresh) {
          raise('ci-failing')
        }
      } else if (open.has(ci) && pr.checksStatus === 'success') {
        end(ci, 'checks-green')
      } else if (open.has(ci) && pr.state !== 'open' && pr.state !== 'draft') {
        end(ci, 'source-gone')
      }

      const ready = track('pr-ready')
      if (facts.ready) {
        if (!open.has(ready) && isNewlyTrue(before?.ready, () => dismissed(ready))) {
          raise('pr-ready')
        }
      } else if (open.has(ready)) {
        end(ready, 'withdrawn')
      }

      const merged = track('pr-merged')
      if (facts.merged && before?.merged === false && !open.has(merged)) {
        raise('pr-merged')
      }
    }

    for (const holdKey of open.keys()) {
      if (!current.has(holdKey)) {
        // the worktree or its PR left the cache, so the update has nothing left to point at
        end(holdKey, 'source-gone')
      }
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
    const pr = lookup.map((key) => cache[key]).find((entry) => entry != null)?.data ?? null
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

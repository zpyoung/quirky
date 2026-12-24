import type { AskAbout } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import type { OpenAsk } from './ask-registry'

type SettlingRegistry = {
  listOpen(): readonly OpenAsk[]
  settleOvertaken(askId: string, reason: string): void
}

/** A pull request seen merged or closed in a repo, by a read that finished at `fetchedAt`. */
export type EndedPullRequest = {
  repoId: string
  number: number
  outcome: 'merged' | 'closed'
  fetchedAt: number
}

/** A pull request an open question waits on, in the repo of the worktree that asked. */
export type AskedPullRequest = { repoId: string; number: number }

/** Reads one pull request by number; null when it can't be read now. */
export type AskedPullRequestLookup = (
  asked: AskedPullRequest
) => Promise<{ state: PRInfo['state']; fetchedAt: number } | null>

type AskAboutPullRequest = OpenAsk & { scope: { worktree_id: string }; spec: { about: AskAbout } }

function decidesMerge(ask: OpenAsk): ask is AskAboutPullRequest {
  return (
    ask.scope.origin === 'cli' && ask.spec.about !== undefined && ask.scope.worktree_id !== null
  )
}

/**
 * Settles the open questions that decide whether `ended` merges, since that is already decided.
 * Only a question that named the pull request itself is settled; hand-off asks stay with their coordinator.
 * A close settles only questions asked before the read that saw it, since a closed pull request can reopen.
 */
export function settleAsksOfEndedPullRequest(
  registry: SettlingRegistry,
  ended: EndedPullRequest
): string[] {
  const overtaken = registry
    .listOpen()
    .filter(decidesMerge)
    .filter(
      (ask) =>
        ask.spec.about.pullRequest === ended.number &&
        getRepoIdFromWorktreeId(ask.scope.worktree_id) === ended.repoId &&
        (ended.outcome === 'merged' || Date.parse(ask.scope.created_at) < ended.fetchedAt)
    )
    // queued asks first, so settling a pane's head never promotes an ask about to settle too
    .toSorted((a, b) => Number(a.surfaced) - Number(b.surfaced))
    .map((ask) => ask.askId)
  for (const askId of overtaken) {
    registry.settleOvertaken(
      askId,
      `overtaken: pull request #${ended.number} was ${ended.outcome}, so this question no longer needs an answer`
    )
  }
  return overtaken
}

const LOOKUPS_PER_SWEEP = 4

/**
 * Looks up, by number, the pull requests that open questions wait on, and settles those questions
 * once their pull request is merged or closed. Needs no window, cached PR or worktree on the PR's branch.
 */
export class AskedPullRequestRecheck {
  private turn = 0
  private sweeping = false

  constructor(
    private readonly registry: () => SettlingRegistry,
    private readonly lookup: AskedPullRequestLookup
  ) {}

  /** Reads a few waited-on pull requests per call, rotating so every one is read in turn. */
  async sweep(): Promise<void> {
    if (this.sweeping) {
      return
    }
    this.sweeping = true
    try {
      const registry = this.registry()
      const asked = new Map<string, AskedPullRequest>()
      for (const ask of registry.listOpen().filter(decidesMerge)) {
        const target = {
          repoId: getRepoIdFromWorktreeId(ask.scope.worktree_id),
          number: ask.spec.about.pullRequest
        }
        asked.set(`${target.repoId}#${target.number}`, target)
      }
      const targets = [...asked.values()]
      if (targets.length === 0) {
        return
      }
      const start = this.turn % targets.length
      const picked = [...targets.slice(start), ...targets.slice(0, start)].slice(
        0,
        LOOKUPS_PER_SWEEP
      )
      this.turn = start + picked.length
      for (const target of picked) {
        const seen = await this.lookup(target).catch(() => null)
        if (seen && (seen.state === 'merged' || seen.state === 'closed')) {
          settleAsksOfEndedPullRequest(registry, {
            ...target,
            outcome: seen.state,
            fetchedAt: seen.fetchedAt
          })
        }
      }
    } finally {
      this.sweeping = false
    }
  }
}

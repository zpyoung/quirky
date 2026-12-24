import type { OpenAsk } from './ask-registry'

type SettlingRegistry = {
  listOpen(): readonly OpenAsk[]
  settleOvertaken(askId: string, reason: string): void
}

/** A pull request seen merged or closed, with every worktree of its repo. */
export type EndedPullRequest = {
  worktreeIds: ReadonlySet<string>
  number: number
  outcome: 'merged' | 'closed'
}

/** Worktrees with an open question that decides a pull request's merge. */
export function worktreesAwaitingPullRequests(registry: SettlingRegistry): Set<string> {
  const worktreeIds = new Set<string>()
  for (const ask of registry.listOpen()) {
    if (ask.spec.about && ask.scope.worktree_id !== null) {
      worktreeIds.add(ask.scope.worktree_id)
    }
  }
  return worktreeIds
}

/**
 * Settles the open questions that decide whether `ended` merges, since that is already decided.
 * Only a question that named the pull request itself is settled; hand-off asks stay with their coordinator.
 */
export function settleAsksOfEndedPullRequest(
  registry: SettlingRegistry,
  ended: EndedPullRequest
): string[] {
  const overtaken = registry
    .listOpen()
    .filter(
      (ask) =>
        ask.scope.origin === 'cli' &&
        ask.spec.about?.pullRequest === ended.number &&
        ask.scope.worktree_id !== null &&
        ended.worktreeIds.has(ask.scope.worktree_id)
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

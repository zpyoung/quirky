import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../shared/github/pull-request-refresh-types'

export type PRRefreshOutcomeObserver = (
  candidate: GitHubPRRefreshCandidate,
  outcome: PRRefreshOutcome
) => void

let primaryOutcomeObserver: PRRefreshOutcomeObserver | null = null
const outcomeObservers = new Set<PRRefreshOutcomeObserver>()

export function setPRRefreshOutcomeObserver(observer: PRRefreshOutcomeObserver | null): void {
  primaryOutcomeObserver = observer
}

export function addPRRefreshOutcomeObserver(listener: PRRefreshOutcomeObserver): () => void {
  outcomeObservers.add(listener)
  return () => {
    outcomeObservers.delete(listener)
  }
}

/** Delivers a fetched PR to host subscribers without depending on the desktop refresh queue. */
export function observePRRefreshOutcome(
  candidate: GitHubPRRefreshCandidate,
  outcome: PRRefreshOutcome
): void {
  primaryOutcomeObserver?.(candidate, outcome)
  for (const listener of outcomeObservers) {
    try {
      listener(candidate, outcome)
    } catch (error) {
      console.error('[pr-refresh] outcome observer failed', error)
    }
  }
}

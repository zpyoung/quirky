import { runPurpose } from '../overview/run-overview'
import type { ObservedRun } from '../store/run-observations'
import type { OutcomeRecords } from './outcome-ledger'

export const isLive = (run: ObservedRun): boolean => runPurpose(run.purpose).group !== 'experiment'

/** Pull requests by the issue they were made for, and runs by the issue they worked on. */
export function attributeWork(records: OutcomeRecords, runs: readonly ObservedRun[]) {
  const runsById = new Map(runs.map((run) => [run.runId, run]))
  const issuesOfRun = new Map<string, Set<string>>()
  const pullRequestsOfRun = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, from: string, to: string) =>
    map.set(from, (map.get(from) ?? new Set()).add(to))
  const rejected = new Set<string>()
  const proposed: OutcomeRecords['links'] = []
  const confirmed: OutcomeRecords['links'] = []
  for (const link of records.links) {
    if (link.state === 'rejected') {
      rejected.add(`${link.from}\0${link.to}`)
    } else if (link.state === 'proposed') {
      proposed.push(link)
    } else {
      confirmed.push(link)
      if (link.kind === 'run-issue') {
        add(issuesOfRun, link.from, link.to)
      } else if (link.kind === 'run-pull-request') {
        add(pullRequestsOfRun, link.from, link.to)
      }
    }
  }
  /** A run without an issue of its own, such as a retry or replay, belongs with its parent. */
  const parentOf = ({ runId, parentRunId }: ObservedRun): ObservedRun | undefined =>
    parentRunId === null || issuesOfRun.has(runId) ? undefined : runsById.get(parentRunId)
  const issuesFor = (run: ObservedRun, seen = new Set<string>()): string[] => {
    const own = issuesOfRun.get(run.runId)
    if (own) {
      return [...own]
    }
    const parent = parentOf(run)
    if (!parent || seen.has(run.runId)) {
      return []
    }
    return issuesFor(parent, seen.add(run.runId)).filter(
      (issue) => !rejected.has(`${run.runId}\0${issue}`)
    )
  }
  const makers = new Map<string, boolean[]>()
  for (const run of runs) {
    for (const pr of pullRequestsOfRun.get(run.runId) ?? []) {
      makers.set(pr, [...(makers.get(pr) ?? []), isLive(run)])
    }
  }
  // A pull request that only an experiment made is not a delivery, whatever its branch is called.
  const isExperiment = (pr: string) => makers.get(pr)?.every((live) => !live) ?? false
  const issuesOfPullRequest = new Map<string, Set<string>>()
  for (const link of confirmed) {
    if (link.kind === 'pull-request-issue' && (link.by !== null || !isExperiment(link.from))) {
      add(issuesOfPullRequest, link.from, link.to)
    }
  }
  const runsOfIssue = new Map<string, ObservedRun[]>()
  const unlinkedRuns: ObservedRun[] = []
  for (const run of runs) {
    const issues = issuesFor(run)
    if (issues.length === 0) {
      unlinkedRuns.push(run)
    }
    for (const issue of issues) {
      const known = runsOfIssue.get(issue)
      if (known) {
        known.push(run)
      } else {
        runsOfIssue.set(issue, [run])
      }
      for (const pr of isLive(run) ? (pullRequestsOfRun.get(run.runId) ?? []) : []) {
        if (!rejected.has(`${pr}\0${issue}`)) {
          add(issuesOfPullRequest, pr, issue)
        }
      }
    }
  }
  const namesOf = new Map(records.pullRequests.map(({ key, mentions }) => [key, mentions.named]))
  const idOf = new Map(records.issues.map(({ key, id }) => [key, id.toUpperCase()]))
  const isNamed = (pr: string, issue: string) =>
    namesOf.get(pr)?.some((name) => name === idOf.get(issue)) ?? false
  return {
    parentOf,
    runsOfIssue,
    unlinkedRuns,
    issuesOfPullRequest,
    pullRequestsOfRun,
    /** Suggestions nobody has settled. One that has an issue may still name another. */
    unsettled: proposed.filter(({ from, to }) => {
      const issues = issuesOfPullRequest.get(from)
      return !issues || (!issues.has(to) && isNamed(from, to))
    })
  }
}

export type Attribution = ReturnType<typeof attributeWork>

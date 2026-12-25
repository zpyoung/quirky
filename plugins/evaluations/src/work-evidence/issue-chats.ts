import type { Attribution } from '../outcomes/work-attribution'
import type { EvaluationsDb } from '../store/evaluations-db'
import { evaluationChats } from './evaluation-chats'
import { WorkEvidenceStore } from './work-evidence-store'
import { pullRequestKeys } from './work-tasks'

/** Those of `issues` that a chat worked on, by a pull request it opened itself. */
export function issuesOfChats(
  db: EvaluationsDb,
  project: string,
  { issuesOfPullRequest }: Pick<Attribution, 'issuesOfPullRequest'>,
  issues: ReadonlySet<string>
): Set<string> {
  const wanted = new Map(
    [...issuesOfPullRequest].filter(([, named]) => [...named].some((issue) => issues.has(issue)))
  )
  if (wanted.size === 0) {
    return new Set()
  }
  const isOfEvaluation = evaluationChats(db)
  return new Set(
    new WorkEvidenceStore(db, project)
      .chatsWithPullRequests()
      .filter((chat) => !isOfEvaluation(chat))
      .flatMap(pullRequestKeys)
      .flatMap((key) => [...(wanted.get(key) ?? [])])
  )
}

import type { Attribution } from '../outcomes/work-attribution'
import type { EvaluationsDb } from '../store/evaluations-db'
import { evaluationChats } from './evaluation-chats'
import { WorkEvidenceStore } from './work-evidence-store'
import { pullRequestKeys } from './work-tasks'

/** The issues that a chat worked on, by a pull request it opened itself. */
export function issuesOfChats(
  db: EvaluationsDb,
  project: string,
  { issuesOfPullRequest }: Pick<Attribution, 'issuesOfPullRequest'>
): Set<string> {
  const isOfEvaluation = evaluationChats(db)
  return new Set(
    new WorkEvidenceStore(db, project)
      .records()
      .filter((record) => record.source === 'chat' && !isOfEvaluation(record))
      .flatMap(pullRequestKeys)
      .flatMap((key) => [...(issuesOfPullRequest.get(key) ?? [])])
  )
}

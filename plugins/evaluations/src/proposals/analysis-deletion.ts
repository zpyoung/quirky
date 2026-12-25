import type { EvaluationsDb } from '../store/evaluations-db'
import { ANALYSIS_DOCUMENTS, ANALYSIS_KIND, analysisCatalog } from './analysis-record'
import { catalogKey } from './record-catalog'

/**
 * Reads nothing, so it also works once the key for private cases is lost. Proposals stay, because
 * people decided about them, and their next check finds that the runs are gone.
 */
export function deleteAnalyses({ db }: Pick<EvaluationsDb, 'db'>, projectKey: string): void {
  const catalog = catalogKey(projectKey, analysisCatalog.name)
  db.prepare('DELETE FROM evaluation_states WHERE project_key = ? AND kind = ?').run(
    projectKey,
    ANALYSIS_KIND
  )
  db.prepare(
    'DELETE FROM evaluation_states WHERE project_key = ? AND kind = ? AND state_id = ?'
  ).run(projectKey, catalog.kind, catalog.stateId)
  for (const kind of ANALYSIS_DOCUMENTS) {
    db.prepare('DELETE FROM evaluation_documents WHERE project_key = ? AND kind = ?').run(
      projectKey,
      kind
    )
  }
}

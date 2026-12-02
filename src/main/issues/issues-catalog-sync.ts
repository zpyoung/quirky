import type Database from '../sqlite/sync-database'
import type { LedgerCatalog } from '../ledger/ledger-owner-resolution'
import { planProjectKeyRemaps, projectIdentityFor } from './issue-project-resolution'
import type { IssueWriter } from './issue-store'
import { applyProjectKeyRemaps, readProjects, refreshSourceRepoIds } from './issues-projects'

/**
 * Aligns stored project rows with the live catalog: dead project keys move to their successor
 * and each live row records its current source repos, which later successions match against.
 */
export function syncProjectIdentities(
  db: Database.Database,
  catalog: LedgerCatalog,
  write: IssueWriter
): void {
  const rows = readProjects(db)
  const remaps = planProjectKeyRemaps(rows, catalog)
  write((scope) => {
    applyProjectKeyRemaps(scope, remaps)
    for (const row of rows) {
      const identity = projectIdentityFor(row.projectKey, catalog)
      if (identity) {
        refreshSourceRepoIds(scope, row.projectKey, identity.sourceRepoIds)
      }
    }
  })
}

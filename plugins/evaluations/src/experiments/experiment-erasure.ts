import { z } from 'zod'
import type { EvaluatorVault } from '../dataset/evaluator-vault'
import { datasetDigest } from '../dataset/experiment-basis'
import { openRecords } from '../records/sealed-records'
import { invalidateFrontiers } from '../search/frontier-store'
import type { EvaluationsDb } from '../store/evaluations-db'
import { ATTEMPT_FOLDER, attemptFolderSchema } from './attempt-folder-record'

const memberRow = z.object({
  experiment_id: z.string(),
  purpose: z.enum(['search', 'shortlist', 'qualification']),
  task_id: z.string(),
  case_key: z.string(),
  digest: z.string()
})

/**
 * Call it in the transaction that erases the case. Results on it stop counting in every trade-off,
 * and nobody's work on it is taken any more. The caller then closes the folders, which hold its text.
 */
export function eraseExperimentsOfCase(
  store: EvaluationsDb,
  vault: EvaluatorVault,
  projectKey: string,
  caseKey: string
): void {
  const members = store.db
    .prepare(
      `SELECT used.experiment_id, experiment.purpose, used.task_id, used.case_key, used.digest
       FROM dataset_experiment_cases used JOIN dataset_experiments experiment
         ON experiment.project_key = used.project_key
         AND experiment.experiment_id = used.experiment_id
       WHERE used.project_key = ? AND used.experiment_id IN
         (SELECT experiment_id FROM dataset_experiment_cases WHERE project_key = ? AND case_key = ?)`
    )
    .all(projectKey, projectKey, caseKey)
    .map((row) => memberRow.parse(row))
  if (members.length === 0) {
    return
  }
  const records = openRecords(store, vault)
  const at = Date.now()
  const datasets = [...Map.groupBy(members, (member) => member.experiment_id).values()].map((all) =>
    datasetDigest(
      all[0].purpose,
      all.map(({ digest }) => digest)
    )
  )
  for (const subject of new Set(datasets)) {
    invalidateFrontiers(records, projectKey, { kind: 'dataset-withdrawn', subject, at })
  }
  const tasks = new Set(
    members.filter((member) => member.case_key === caseKey).map((member) => member.task_id)
  )
  for (const key of records.openStates(projectKey, ATTEMPT_FOLDER)) {
    const stored = records.state(key)
    const folder = attemptFolderSchema.parse(stored?.state)
    if (stored && tasks.has(folder.taskId)) {
      records.saveState(key, stored.revision, {
        state: { ...folder, phase: 'missing' },
        isOpen: false,
        at
      })
    }
  }
}

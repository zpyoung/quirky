import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { answer } from '../dataset/dataset-commands'
import type { Actor } from '../evidence/evidence-records'
import type { AttemptFolder } from './attempt-folder-record'
import { takeResult, type AttemptWork, type FindWork, type StoredFolder } from './attempt-folders'
import { attemptStatementSchema, type RecordedStore } from './attempt-recording'

const TASK_SHOWN = 600
// Panel messages are capped at 64 KiB, and a character can take several bytes.
const TEXT_PART = 12_000

export const attemptResultsSchema = z
  .array(attemptStatementSchema.extend({ workspaceId: z.string().min(1).max(128) }))
  .min(1)
  .max(10)

export function textPart(text: string, offset: number) {
  const end = offset + TEXT_PART
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null }
}

/** What someone needs to do the work, and nothing that says what the case is about. */
export function taskText(
  { datasets }: RecordedStore,
  datasetExperimentId: string,
  { taskId }: Pick<AttemptFolder, 'taskId'>
): string {
  const inputs = datasets.experiments
    .evaluatorTasks(datasetExperimentId)
    .find((item) => item.taskId === taskId)?.body?.participant
  if (!inputs) {
    throw new DatasetProblem('case_withdrawn')
  }
  const { requirements, environment } = inputs
  const runtime =
    environment.runtime === 'node' && environment.minimumMajor
      ? `Node.js ${environment.minimumMajor}+`
      : null
  return [requirements, runtime, environment.notes].filter((part) => part !== null).join('\n\n')
}

export function shownFolders(
  store: RecordedStore,
  { datasetExperimentId, attempts }: AttemptWork,
  folders: readonly StoredFolder[]
) {
  // A crash left the others half made, and the next pass deletes them with whatever is in them.
  return folders
    .filter(({ phase }) => phase === 'open')
    .map((folder) => {
      const task = taskText(store, datasetExperimentId, folder)
      return {
        workspaceId: folder.workspaceId,
        path: folder.path,
        phase: folder.phase,
        arm: folder.arm,
        number: attempts.findIndex(({ operationId }) => operationId === folder.operationId) + 1,
        task: task.slice(0, TASK_SHOWN),
        isWholeTask: task.length <= TASK_SHOWN
      }
    })
    .sort((left, right) => left.number - right.number)
}

/** One refusal doesn't keep the others from being saved. */
export async function takeResults(
  store: RecordedStore,
  results: z.infer<typeof attemptResultsSchema>,
  by: Actor,
  findWork?: FindWork
) {
  const refused: { workspaceId: string; problem: string; detail: string | null }[] = []
  for (const { workspaceId, ...statement } of results) {
    const taken = await answer(async () => {
      await takeResult(store, workspaceId, statement, by, findWork)
      return {}
    })
    if ('problem' in taken) {
      refused.push({ workspaceId, ...taken })
    }
  }
  return { taken: results.length - refused.length, refused }
}

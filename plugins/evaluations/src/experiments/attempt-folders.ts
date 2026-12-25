import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatasetProblem } from '../dataset/case-store'
import { newWorkspaceId, type HostFolders } from '../dataset/evaluation-workspaces'
import type { Actor } from '../evidence/evidence-records'
import { sumOrNull } from '../evidence/unit-range'
import type { StateKey } from '../records/evaluation-records'
import { ATTEMPT_FOLDER, attemptFolderSchema, type AttemptFolder } from './attempt-folder-record'
import {
  loadRecorded,
  recordedOrdinals,
  saveRecording,
  type AttemptStatement,
  type RecordedStore
} from './attempt-recording'
import { subjectsOf } from './experiment-approval'
import { EXPERIMENT, openRun } from './experiment-run'
import { trialLedgerSchema } from './trial-ledger-schema'
import { buildTrialSchedule } from './trial-schedule'

export const MOST_OPEN_FOLDERS = 10

/** A row that says `opening` but isn't here was left by a crash, before anyone could work in it. */
const openingNow = new Set<string>()

export type StoredFolder = AttemptFolder & { workspaceId: string; path: string | null }

/** The system may clear its temporary folder, and these hold work for days. */
export function attemptHostFolders(profile: string): HostFolders {
  return {
    async create(name) {
      const path = join(profile, 'attempts', name)
      await mkdir(path, { recursive: true, mode: 0o700 })
      return { path, hostWorkspaceId: name }
    }
  }
}

/** What someone has to make, in the order in which they make it. */
export type AttemptWork = {
  datasetExperimentId: string
  attempts: readonly {
    operationId: string
    ordinal: number
    taskId: string
    arm: string
    /** What the dataset calls the arm. */
    subject: string
    repeat: number
  }[]
}
/** Throws once no folder may be opened, or no result taken, under this ID any more. */
export type FindWork = (store: RecordedStore, workId: string, step: 'open' | 'take') => AttemptWork

const folderKey = ({ projectKey }: RecordedStore, stateId: string): StateKey => ({
  projectKey,
  kind: ATTEMPT_FOLDER,
  stateId
})

export function folderOf(store: RecordedStore, workspaceId: string): AttemptFolder {
  const stored = store.records.state(folderKey(store, workspaceId))
  if (!stored) {
    throw new DatasetProblem('folder_not_found')
  }
  return attemptFolderSchema.parse(stored.state)
}

function openRow(store: RecordedStore, workspaceId: string) {
  const stored = store.records.state(folderKey(store, workspaceId))
  return stored?.isOpen
    ? { folder: attemptFolderSchema.parse(stored.state), revision: stored.revision }
    : null
}

type FolderEnd = { phase: 'taken' } | { phase: 'missing'; spentMicros: number | null }

/** Nobody could work in it yet. */
const NEVER_USED: FolderEnd = { phase: 'missing', spentMicros: 0 }

function endFolder(store: RecordedStore, workspaceId: string, end: FolderEnd): void {
  const row = openRow(store, workspaceId)
  if (row) {
    store.records.saveState(folderKey(store, workspaceId), row.revision, {
      state: { ...row.folder, ...end },
      isOpen: false,
      at: Date.now()
    })
  }
}

/** Those a person can work in. A folder that the system cleared has no path. */
export function openFolders(store: RecordedStore, experimentId?: string): StoredFolder[] {
  return store.records.openStates(store.projectKey, ATTEMPT_FOLDER).flatMap(({ stateId }) => {
    const folder = openRow(store, stateId)?.folder
    if (!folder || (experimentId && folder.experimentId !== experimentId)) {
      return []
    }
    const directory = store.datasets.workspaces.directory(stateId)
    const path = directory && join(directory, 'repository')
    return [{ ...folder, workspaceId: stateId, path: path && existsSync(path) ? path : null }]
  })
}

/** What was spent in folders that ended without a result. Null as soon as nobody knows it for one. */
export const spentWithoutResult = (store: RecordedStore, experimentId: string): number | null =>
  sumOrNull(
    store.records.closedStates(store.projectKey, ATTEMPT_FOLDER).flatMap(({ stateId }) => {
      const folder = folderOf(store, stateId)
      return folder.phase === 'missing' && folder.experimentId === experimentId
        ? [folder.spentMicros ?? null]
        : []
    })
  )

/** Of all projects, because one open folder makes hidden tests wait everywhere. */
export function openFolderCount({ datasets }: RecordedStore): number {
  return datasets.cases.store.db
    .prepare('SELECT 1 FROM evaluation_states WHERE kind = ? AND is_open = 1')
    .all(ATTEMPT_FOLDER).length
}

/** Null before approval. The schedule was fixed with the plan. */
export function attemptPlan(store: RecordedStore, experimentId: string) {
  const { value } = loadRecorded(store, experimentId)
  const opened = openRun(store.records, {
    projectKey: store.projectKey,
    kind: EXPERIMENT,
    stateId: experimentId
  })
  return opened && value.approval
    ? {
        ...opened,
        value,
        approval: value.approval,
        ledger: trialLedgerSchema.parse(opened.stored.state)
      }
    : null
}

export function plannedWork({
  run,
  value,
  approval
}: NonNullable<ReturnType<typeof attemptPlan>>): AttemptWork {
  const subjects = subjectsOf(value.file)
  return {
    datasetExperimentId: approval.datasetExperimentId,
    attempts: buildTrialSchedule(run.frozen).map(
      ({ operationId, ordinal, caseId, armId, repeat }) => ({
        operationId,
        ordinal,
        taskId: caseId,
        arm: armId,
        subject: subjects.get(armId) ?? '',
        repeat
      })
    )
  }
}

const experimentWork: FindWork = (store, experimentId, step) => {
  const plan = attemptPlan(store, experimentId)
  if (!plan || !plan.stored.isOpen || plan.ledger.phase !== 'running') {
    throw new DatasetProblem('experiment_ended')
  }
  if (step === 'open' && plan.value.scoresWhatIsThere) {
    throw new DatasetProblem('scoring_started')
  }
  return plannedWork(plan)
}

/** Deletes a folder that a crash left half made. Its attempt gets a new one. */
export async function removeHalfMade(store: RecordedStore, workspaceId: string): Promise<void> {
  if (openRow(store, workspaceId)?.folder.phase === 'opening' && !openingNow.has(workspaceId)) {
    await store.datasets.workspaces.close(workspaceId)
    endFolder(store, workspaceId, NEVER_USED)
  }
}

export async function removeUnfinished(store: RecordedStore, experimentId: string): Promise<void> {
  for (const { workspaceId } of openFolders(store, experimentId)) {
    await removeHalfMade(store, workspaceId)
  }
}

/** The next attempt nobody has a folder or a result for, with its row saved. */
function claimNext(store: RecordedStore, experimentId: string, findWork: FindWork) {
  return store.records.transaction(() => {
    const { datasetExperimentId, attempts } = findWork(store, experimentId, 'open')
    const folders = openFolders(store, experimentId)
    const recorded = recordedOrdinals(store, experimentId)
    const trial = attempts.find(
      ({ operationId, ordinal }) =>
        !recorded.has(ordinal) && folders.every((folder) => folder.operationId !== operationId)
    )
    if (!trial || folders.length >= MOST_OPEN_FOLDERS) {
      return null
    }
    const workspaceId = newWorkspaceId()
    const folder: AttemptFolder = {
      experimentId,
      operationId: trial.operationId,
      taskId: trial.taskId,
      arm: trial.arm,
      repeat: trial.repeat,
      phase: 'opening'
    }
    openingNow.add(workspaceId)
    store.records.openState(folderKey(store, workspaceId), {
      documentDigest: null,
      state: folder,
      at: Date.now()
    })
    return { workspaceId, folder, datasetExperimentId }
  })
}

/** Opens folders for the next attempts, in the frozen order. Ask again for those there was no time for. */
export async function openAttemptFolders(
  store: RecordedStore,
  experimentId: string,
  deadline: number,
  findWork: FindWork = experimentWork
): Promise<number> {
  await removeUnfinished(store, experimentId)
  let opened = 0
  while (opened === 0 || Date.now() < deadline) {
    const claimed = claimNext(store, experimentId, findWork)
    if (!claimed) {
      break
    }
    const { workspaceId, folder, datasetExperimentId } = claimed
    try {
      await store.datasets.experiments.openWorkspace(
        datasetExperimentId,
        folder.taskId,
        workspaceId
      )
      store.records.transaction(() => {
        const row = openRow(store, workspaceId)
        if (row) {
          const state = { ...row.folder, phase: 'open' as const }
          store.records.saveState(folderKey(store, workspaceId), row.revision, {
            state,
            isOpen: true,
            at: Date.now()
          })
        }
      })
      opened += 1
    } catch (error) {
      await store.datasets.workspaces.close(workspaceId)
      store.records.transaction(() => endFolder(store, workspaceId, NEVER_USED))
      throw error
    } finally {
      openingNow.delete(workspaceId)
    }
  }
  return opened
}

/**
 * Saves the change before it deletes the folder, so a crash at any point leaves one or the other.
 * Taking the same folder again changes nothing.
 */
export async function takeResult(
  store: RecordedStore,
  workspaceId: string,
  statement: AttemptStatement,
  by: Actor,
  findWork: FindWork = experimentWork
): Promise<void> {
  const { records, datasets } = store
  const folder = folderOf(store, workspaceId)
  if (folder.phase === 'taken') {
    await datasets.workspaces.close(workspaceId)
    return
  }
  const { datasetExperimentId } = findWork(store, folder.experimentId, 'take')
  const path = openFolders(store, folder.experimentId).find(
    (open) => open.workspaceId === workspaceId
  )?.path
  if (!path) {
    const spentMicros = statement.spend?.micros ?? null
    records.transaction(() => endFolder(store, workspaceId, { phase: 'missing', spentMicros }))
    await datasets.workspaces.close(workspaceId)
    throw new DatasetProblem('folder_missing')
  }
  const task = datasets.experiments
    .evaluatorTasks(datasetExperimentId)
    .find(({ taskId }) => taskId === folder.taskId)
  if (!task?.body) {
    throw new DatasetProblem('case_withdrawn')
  }
  const change = await datasets.workspaces.collect(workspaceId, task.body.participant)
  records.transaction(() => {
    if (folderOf(store, workspaceId).phase === 'taken') {
      return
    }
    // The case may have been erased, or the folder closed, while the change was read.
    if (!openRow(store, workspaceId)) {
      throw new DatasetProblem('workspace_closed')
    }
    const trial = findWork(store, folder.experimentId, 'take').attempts.find(
      ({ operationId }) => operationId === folder.operationId
    )
    if (!trial) {
      throw new Error('attempt_not_planned')
    }
    saveRecording(store, folder.experimentId, trial.ordinal, {
      ...statement,
      input: task.inputDigest,
      operationId: folder.operationId,
      change,
      by,
      at: Date.now()
    })
    endFolder(store, workspaceId, { phase: 'taken' })
  })
  await datasets.workspaces.close(workspaceId)
}

/** Deletes work that wasn't taken, so only a person may ask for it. The attempt can be made again. */
export async function closeFolder(
  store: RecordedStore,
  workspaceId: string,
  spentMicros: number | null = null
): Promise<void> {
  folderOf(store, workspaceId)
  store.records.transaction(() => endFolder(store, workspaceId, { phase: 'missing', spentMicros }))
  await store.datasets.workspaces.close(workspaceId)
}

export function forgetOpeningFolders(): void {
  openingNow.clear()
}

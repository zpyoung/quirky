import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { answer, isEvaluator, uploads, type WithProjectDb } from '../dataset/dataset-commands'
import { ownerActor } from '../evidence/owner-actor'
import {
  attemptResultsSchema,
  takeResults,
  taskText,
  textPart
} from '../experiments/attempt-folder-pages'
import {
  closeFolder,
  folderOf,
  openAttemptFolders,
  openFolderCount
} from '../experiments/attempt-folders'
import type { RecordedStore } from '../experiments/attempt-recording'
import { COMMAND_MS } from '../experiments/experiment-commands'
import { storeOpener } from '../experiments/experiment-steps'
import { awaitedWork, checkId, checkOf, checkProgress, checkWork } from './check-attempts'
import { addDraft } from './imported-drafts'
import {
  addManualSearch,
  awaitedCheck,
  loadManualSearch,
  MANUAL_SEARCH,
  removeManualSearch,
  saveManualSearch
} from './manual-search'
import { digestArtifact, parseDraftFile, parseSearchFile } from './search-file'
import { startSearch } from './search-opening'
import {
  briefText,
  describeSearch,
  readSearch,
  readSearchFolders,
  setupText,
  shortlistText
} from './search-pages'
import { searchKeyOf } from './search-run'
import { freezeSearch } from './search-runner'
import { advanceManualSearch, endSearch } from './search-steps'

const LIST_LIMIT = 50

const projectKey = z.string().min(1)
const searchId = z.string().min(1).max(128)
const attemptId = z.string().min(1).max(128)
const workspaceId = z.string().min(1).max(128)
const uploadId = z.string().min(1).max(64)
const shownDigest = z.string().max(64)
const offset = z.number().int().nonnegative().default(0)

const readInput = z.discriminatedUnion('view', [
  z.strictObject({ projectKey, view: z.literal('list') }),
  z.strictObject({ projectKey, view: z.enum(['search', 'folders']), searchId }),
  z.strictObject({ projectKey, view: z.enum(['brief', 'shortlist']), searchId, offset }),
  z.strictObject({ projectKey, view: z.literal('setup'), searchId, attemptId, offset }),
  z.strictObject({ projectKey, view: z.literal('task'), workspaceId, offset })
])
const actInput = z.discriminatedUnion('action', [
  z.strictObject({ projectKey, action: z.literal('create'), uploadId }),
  z.strictObject({
    projectKey,
    action: z.enum(['start', 'freeze-shortlist']),
    searchId,
    /** Of what the person was looking at. */
    shownDigest
  }),
  /** `attemptId` is the one of the brief that the draft answers. */
  z.strictObject({ projectKey, action: z.literal('add-draft'), searchId, attemptId, uploadId }),
  z.strictObject({
    projectKey,
    action: z.enum(['remove', 'open-folders', 'score-available', 'stop', 'continue']),
    searchId
  }),
  z.strictObject({
    projectKey,
    action: z.literal('take-results'),
    searchId,
    results: attemptResultsSchema
  }),
  z.strictObject({ projectKey, action: z.literal('close-folder'), searchId, workspaceId })
])

function taskOf(store: RecordedStore, wanted: string): string {
  const folder = folderOf(store, wanted)
  const work = checkWork(store, folder.experimentId)
  return taskText(store, work?.datasetExperimentId ?? '', folder)
}

export async function readSearches(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
): Promise<object> {
  const input = readInput.parse(rawInput)
  const openStore = storeOpener(context, input.projectKey, withProjectDb)
  return answer(() =>
    openStore(async (store): Promise<object> => {
      const { records } = store
      const open = records.openStates(input.projectKey, MANUAL_SEARCH)
      const closed = records.closedStates(input.projectKey, MANUAL_SEARCH)
      const counts = { open: open.length, ended: closed.length }
      if (!isEvaluator(context)) {
        if (input.view !== 'list') {
          throw new Error('scope_denied')
        }
        // A paired device gets counts only: a setup or a task can say what a case is about.
        return { counts }
      }
      switch (input.view) {
        case 'list': {
          const all = [...open.toReversed(), ...closed].map(({ stateId }) =>
            describeSearch(store, stateId)
          )
          // Only its own page closes a folder, so a search that has one is never cut off.
          const ranked = all.toSorted(
            (left, right) => Number(right.folders > 0) - Number(left.folders > 0)
          )
          return {
            counts,
            folders: openFolderCount(store),
            searches: ranked.slice(0, LIST_LIMIT)
          }
        }
        case 'search':
          return readSearch(store, input.searchId)
        case 'folders':
          return readSearchFolders(store, input.searchId)
        case 'brief':
          return textPart(briefText(store, input.searchId), input.offset)
        case 'shortlist':
          return textPart(shortlistText(store, input.searchId), input.offset)
        case 'setup':
          return textPart(setupText(store, input.searchId, input.attemptId), input.offset)
        case 'task':
          return textPart(taskOf(store, input.workspaceId), input.offset)
      }
    })
  )
}

function awaitedOrThrow(store: RecordedStore, wanted: string): string {
  const awaited = awaitedCheck(store, wanted)
  if (awaited === null) {
    throw new DatasetProblem('check_ended')
  }
  return awaited
}

function scoreAvailable(store: RecordedStore, wanted: string): void {
  store.records.transaction(() => {
    const awaited = awaitedOrThrow(store, wanted)
    if (!checkProgress(store, checkId(wanted, awaited))?.done) {
      throw new DatasetProblem('nothing_to_score')
    }
    saveManualSearch(store, wanted, (value) => ({
      ...value,
      checks: {
        ...value.checks,
        [awaited]: { ...value.checks[awaited], scoresWhatIsThere: true }
      }
    }))
  })
}

function assertOwnFolder(store: RecordedStore, wanted: string, folders: readonly string[]): void {
  if (folders.some((id) => checkOf(folderOf(store, id).experimentId).searchId !== wanted)) {
    throw new DatasetProblem('folder_not_found')
  }
}

export async function changeSearches(
  context: Context,
  rawInput: unknown,
  withProjectDb: WithProjectDb
): Promise<object> {
  const input = actInput.parse(rawInput)
  const by = ownerActor(context)
  const { projectKey: project } = input
  const openStore = storeOpener(context, project, withProjectDb)
  const deadline = Date.now() + COMMAND_MS
  /** So that the page can show what follows from it. The background step would do the same. */
  const goOn = async (wanted: string) => {
    await advanceManualSearch(openStore, project, wanted, { now: Date.now, deadline })
    return { searchId: wanted }
  }
  return answer(async (): Promise<object> => {
    switch (input.action) {
      case 'create': {
        const parsed = parseSearchFile(
          uploads.take(`${project}/${input.uploadId}`, 'search_file_unreadable')
        )
        if (!parsed.ok) {
          return { reasons: parsed.reasons }
        }
        const operationId = `search-${randomUUID()}`
        return openStore(async (store) => ({
          searchId: addManualSearch(store, { operationId, file: parsed.file, by })
        }))
      }
      case 'add-draft': {
        const parsed = parseDraftFile(
          uploads.take(`${project}/${input.uploadId}`, 'search_file_unreadable')
        )
        if (!parsed.ok) {
          return { searchId: input.searchId, reasons: parsed.reasons }
        }
        await openStore(async (store) =>
          addDraft(store, input.searchId, { attemptId: input.attemptId, file: parsed.file, by })
        )
        return goOn(input.searchId)
      }
      case 'stop':
        await openStore(async (store) => {
          if (!loadManualSearch(store, input.searchId).isOpen) {
            throw new DatasetProblem('search_ended')
          }
          endSearch(store, input.searchId, 'cancelled', Date.now())
        })
        return goOn(input.searchId)
      case 'freeze-shortlist':
        await openStore(async ({ records }) => {
          const key = searchKeyOf(project, input.searchId)
          if (!freezeSearch(records, { digestArtifact }, key, input.shownDigest, Date.now())) {
            throw new DatasetProblem('shortlist_changed')
          }
        })
        return goOn(input.searchId)
      case 'continue':
        return goOn(input.searchId)
      default:
    }
    return openStore(async (store): Promise<object> => {
      const { searchId: wanted } = input
      switch (input.action) {
        case 'start':
          startSearch(store, wanted, { shownDigest: input.shownDigest, by }, Date.now())
          return { searchId: wanted }
        case 'remove':
          removeManualSearch(store, wanted)
          return { searchId: null }
        case 'open-folders': {
          const id = checkId(wanted, awaitedOrThrow(store, wanted))
          return {
            searchId: wanted,
            opened: await openAttemptFolders(store, id, deadline, awaitedWork)
          }
        }
        case 'take-results':
          assertOwnFolder(
            store,
            wanted,
            input.results.map((result) => result.workspaceId)
          )
          return { searchId: wanted, ...(await takeResults(store, input.results, by, awaitedWork)) }
        case 'close-folder':
          assertOwnFolder(store, wanted, [input.workspaceId])
          await closeFolder(store, input.workspaceId)
          return { searchId: wanted }
        case 'score-available':
          scoreAvailable(store, wanted)
          return { searchId: wanted }
        default:
          throw new Error('unknown_action')
      }
    })
  })
}

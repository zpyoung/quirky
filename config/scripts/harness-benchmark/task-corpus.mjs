import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { digestOf } from './run-records-v1.ts'

export const CORPUS_FOLDER = path.join(import.meta.dirname, 'corpus')
export const CHECK_FOLDER = 'checks'
const CANARY = /hidden-check-canary: ([0-9a-f-]{36})/

function readFolder(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name)
      return { name: path.relative(folder, file), content: readFileSync(file, 'utf8') }
    })
    .toSorted((left, right) => (left.name < right.name ? -1 : 1))
}

function readTask(corpusFolder, entry) {
  const folder = path.join(corpusFolder, entry.taskId)
  const hiddenChecks = readFolder(path.join(folder, 'hidden'))
  const standinEdits = readFileSync(path.join(folder, 'standin-edits.json'), 'utf8')
  const canaries = new Set(hiddenChecks.map(({ content }) => CANARY.exec(content)?.[1]))
  const [canary] = canaries
  if (canaries.size !== 1 || !canary || JSON.parse(standinEdits).canary !== canary) {
    throw new Error(`${entry.taskId}: every hidden file must carry the same canary`)
  }
  const starter = entry.starter ? readFolder(path.join(folder, 'starter')) : []
  const publicChecks = readFolder(path.join(folder, 'public'))
  const prompt = readFileSync(path.join(folder, 'prompt.md'), 'utf8')
  return {
    ...entry,
    prompt,
    starter,
    publicChecks,
    hiddenChecks,
    canary,
    standinEdits: JSON.parse(standinEdits),
    taskDigest: digestOf({ entry, prompt, starter, publicChecks, hiddenChecks })
  }
}

/**
 * Loads the pinned tasks. The result holds hidden checks and reference edits, so only the runner
 * may read it. Workers get a copy of the snapshot from `task-snapshot.mjs`.
 */
export function loadCorpus({ corpusFolder = CORPUS_FOLDER, taskIds } = {}) {
  const { corpusId, corpusVersion, tasks } = JSON.parse(
    readFileSync(path.join(corpusFolder, 'corpus.json'), 'utf8')
  )
  const unknown = taskIds?.filter((id) => !tasks.some(({ taskId }) => taskId === id)) ?? []
  if (unknown.length > 0) {
    throw new Error(`The corpus has no task ${unknown.join(', ')}`)
  }
  const chosen = taskIds ? tasks.filter(({ taskId }) => taskIds.includes(taskId)) : tasks
  const loaded = chosen.map((entry) => readTask(corpusFolder, entry))
  return {
    corpusId,
    corpusVersion,
    corpusDigest: digestOf(loaded.map(({ taskId, taskDigest }) => [taskId, taskDigest])),
    tasks: loaded
  }
}

export const toMicros = (dollars) => String(Math.round(dollars * 1_000_000))

/** The part of a task that may leave the runner: pins and digests, no prompt and no checks. */
export function exportTask(task) {
  const { taskId, kind, revision, snapshotDigest, taskDigest, allowedTools } = task
  const { mayChange, expectedTests, dataAccess, budget } = task
  return {
    taskId,
    kind,
    revision,
    snapshotDigest,
    taskDigest,
    allowedTools,
    budget: exportBudget(budget),
    mayChange,
    expectedTests,
    dataAccess
  }
}

export function exportBudget({ timeoutMs, maxCostUsd, maxFollowUps }) {
  return { timeoutMs, maxCostMicros: toMicros(maxCostUsd), maxFollowUps }
}

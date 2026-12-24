import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { NOT_A_FILE, fileDigests } from './folder-digest.mjs'
import { CHECK_FOLDER } from './task-corpus.mjs'

const CHECK_TIME_LIMIT_MS = 60_000
const FEEDBACK_LIMIT = 4000
const REPORTER = path.join(import.meta.dirname, 'check-event-reporter.mjs')
const LOADER = pathToFileURL(path.join(import.meta.dirname, 'typescript-source-loader.mjs')).href

/** Thrown when a check could not run, which says nothing about the worker. */
export class CheckError extends Error {}

function runNodeTest(folder, files, resultFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        LOADER,
        '--test',
        `--test-reporter=${REPORTER}`,
        `--test-reporter-destination=${resultFile}`,
        ...files
      ],
      {
        cwd: folder,
        // The work under test runs here, so it gets no key and no path of the person running this
        env: { PATH: process.env.PATH, HOME: folder, TMPDIR: folder },
        detached: true,
        stdio: 'ignore'
      }
    )
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }, CHECK_TIME_LIMIT_MS)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(new CheckError(`the check could not start (${error.code})`))
    })
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function runChecks(checks, { workspace, scoringRoot, taskId, group }) {
  const folder = await mkdtemp(path.join(scoringRoot, `${taskId}-${group}-`))
  // Outside the folder that the work under test runs in, so that it cannot add results
  const resultFile = path.join(scoringRoot, `${randomUUID()}.jsonl`)
  try {
    await cp(workspace, folder, {
      recursive: true,
      filter: async (source) => {
        const stats = await lstat(source)
        const isCheckFolder = path.relative(workspace, source) === CHECK_FOLDER
        return !isCheckFolder && (stats.isFile() || stats.isDirectory())
      }
    })
    await mkdir(path.join(folder, CHECK_FOLDER))
    for (const { name, content } of checks) {
      await writeFile(path.join(folder, CHECK_FOLDER, name), content)
    }
    await writeFile(resultFile, '')
    await runNodeTest(
      folder,
      checks.map(({ name }) => path.join(CHECK_FOLDER, name)),
      resultFile
    )
    const lines = (await readFile(resultFile, 'utf8')).split('\n').filter(Boolean)
    const results = lines.map((line) => JSON.parse(line))
    return results.map((result) => ({
      ...result,
      message: result.message?.replaceAll(folder, '.')
    }))
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
    await rm(resultFile, { force: true })
  }
}

const named = (task, prefix) => task.hiddenChecks.filter(({ name }) => name.startsWith(prefix))
const passes = (results) => results.filter(({ passed }) => passed).length

/** Runs the checks the worker can read too, and describes what failed in words it may see. */
export async function runPublicCheck(task, { workspace, scoringRoot }) {
  const results = await runChecks(task.publicChecks, {
    workspace,
    scoringRoot,
    taskId: task.taskId,
    group: 'public'
  })
  const failed = results.filter(({ passed }) => !passed)
  return {
    passed: failed.length === 0 && passes(results) === task.expectedTests.public,
    feedback: failed
      .map(({ name, message }) => `- ${name}\n${message ?? 'no message'}`)
      .join('\n\n')
      .slice(0, FEEDBACK_LIMIT)
  }
}

/**
 * Judges finished work with checks the worker never saw. It runs on a copy, with its own copies of
 * the checks, so nothing the worker did to the check files counts.
 */
export async function runIndependentCheck(task, { workspace, snapshot, scoringRoot }) {
  const [before, after] = await Promise.all([fileDigests(snapshot), fileDigests(workspace)])
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (name) => before.get(name) !== after.get(name)
  )
  const unexpected = changed.filter(
    (name) =>
      after.get(name) === NOT_A_FILE || !task.mayChange.some((prefix) => name.startsWith(prefix))
  )
  const options = { workspace, scoringRoot, taskId: task.taskId }
  const [acceptance, regression] = await Promise.all(
    ['acceptance', 'regression'].map((group) =>
      runChecks(named(task, group), { ...options, group })
    )
  )
  const { expectedTests } = task
  const verdict = {
    acceptancePassed: passes(acceptance),
    acceptanceExpected: expectedTests.acceptance,
    regressionPassed: passes(regression),
    regressionExpected: expectedTests.regression,
    unexpectedChanges: unexpected.length,
    changedFiles: changed.length
  }
  return { verified: failureReason(verdict) === null, ...verdict }
}

/** Why work was not verified, most serious first, or null when it was. */
export function failureReason(verdict) {
  if (verdict.regressionPassed !== verdict.regressionExpected) {
    return 'regression-failed'
  }
  if (verdict.acceptancePassed !== verdict.acceptanceExpected) {
    return 'acceptance-failed'
  }
  return verdict.unexpectedChanges > 0 ? 'unexpected-change' : null
}

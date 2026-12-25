import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { cp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { prepareScoring } from './check-process.mjs'
import { runIndependentCheck, runPublicCheck } from './independent-check.mjs'
import { loadCorpus } from './task-corpus.mjs'
import { buildTaskSnapshot, openTaskSource } from './task-snapshot.mjs'
import { confinementKind, repositoryFolders } from './worker-confinement.mjs'

/** Applies one of a task's reference edits, as the stand-in model would ask for them. */
export async function applyEdits(workspace, edits) {
  for (const { path: name, content, oldText, newText } of edits) {
    const file = path.join(workspace, name)
    if (content !== undefined) {
      writeFileSync(file, content)
      continue
    }
    const before = await readFile(file, 'utf8')
    if (before.split(oldText).length !== 2) {
      throw new Error(`${name}: the reference edit does not match exactly once`)
    }
    writeFileSync(
      file,
      before.replace(oldText, () => newText)
    )
  }
}

/** Proves that a task can fail: its checks must reject the start and accept the reference work. */
async function verifyTask(task, { root, gitDir, scoring }) {
  const problems = []
  const snapshot = path.join(root, `${task.taskId}-snapshot`)
  const digest = await buildTaskSnapshot(task, { gitDir, folder: snapshot })
  if (digest !== task.snapshotDigest) {
    problems.push(`its snapshot is ${digest}, not the pinned ${task.snapshotDigest}`)
  }
  const isControl = task.kind === 'clean-control'
  const judge = async (workspace) => ({
    check: await runIndependentCheck(task, { workspace, snapshot, scoring }),
    public: await runPublicCheck(task, { workspace, scoring })
  })
  const start = await judge(snapshot)
  if (start.check.regressionPassed !== task.expectedTests.regression) {
    problems.push('its regression checks fail before any work')
  }
  if (start.check.verified !== isControl || start.public.passed !== isControl) {
    problems.push(`its checks ${start.check.verified ? 'accept' : 'reject'} the untouched start`)
  }
  const { canary: _canary, ...variants } = task.standinEdits
  for (const [name, edits] of Object.entries(variants)) {
    const workspace = path.join(root, `${task.taskId}-${name}`)
    await cp(snapshot, workspace, { recursive: true })
    await applyEdits(workspace, edits)
    const { check, public: publicCheck } = await judge(workspace)
    if (check.verified !== (name === 'solve') || (name === 'solve' && !publicCheck.passed)) {
      problems.push(`its checks give the wrong answer for "${name}": ${JSON.stringify(check)}`)
    }
  }
  return problems
}

const { values } = parseArgs({ options: { cache: { type: 'string' } } })
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'harness-corpus-')))
const cacheFolder = values.cache ? path.resolve(values.cache) : path.join(root, 'source.git')
try {
  mkdirSync(path.dirname(cacheFolder), { recursive: true })
  const { tasks } = loadCorpus()
  const scoring = await prepareScoring({
    root,
    confinement: confinementKind(),
    hidden: await repositoryFolders()
  })
  const sourceFor = await openTaskSource(tasks, { cacheFolder })
  for (const task of tasks) {
    const problems = await verifyTask(task, {
      root,
      gitDir: sourceFor(task.revision),
      scoring
    })
    console.log(`${problems.length === 0 ? 'ok' : 'FAILED'} ${task.taskId}`)
    for (const problem of problems) {
      console.log(`  ${problem}`)
      process.exitCode = 1
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}

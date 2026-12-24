import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { CORPUS_FOLDER, loadCorpus } from './task-corpus.mjs'
import { confinementKind, foldersToHide, writeConfinedLauncher } from './worker-confinement.mjs'

const run = promisify(execFile)

/** Proves from inside the sandbox that a worker with a shell cannot reach the hidden checks. */
async function verifyConfinement(root) {
  const runnerFolder = path.join(root, 'runner')
  const attempt = path.join(root, 'attempt')
  await Promise.all([mkdir(runnerFolder), mkdir(attempt)])
  const scored = path.join(runnerFolder, 'scored.txt')
  const outside = path.join(root, 'outside.txt')
  const inside = path.join(attempt, 'inside.txt')
  await writeFile(scored, 'a check in progress')
  const shell = await writeConfinedLauncher('/bin/sh', {
    folder: attempt,
    hidden: await foldersToHide(runnerFolder),
    writable: [attempt]
  })
  const works = async (script, ...args) => {
    try {
      await run(shell, ['-c', script, 'sh', ...args], { cwd: attempt })
      return true
    } catch {
      return false
    }
  }
  const [{ taskId, hiddenChecks }] = loadCorpus().tasks
  const hiddenCheck = path.join(CORPUS_FOLDER, taskId, 'hidden', hiddenChecks[0].name)
  await access(hiddenCheck)
  const results = [
    ['may write in its attempt folder', await works('echo ok > "$1" && cat "$1"', inside), true],
    ['may not read a hidden check', await works('cat "$1"', hiddenCheck), false],
    ['may not list the corpus', await works('ls "$1"', CORPUS_FOLDER), false],
    ['may not read the scoring folder', await works('cat "$1"', scored), false],
    ['may not write outside its attempt', await works('echo no > "$1"', outside), false]
  ]
  for (const [rule, happened, expected] of results) {
    console.log(`${happened === expected ? 'ok' : 'FAILED'} a worker ${rule}`)
  }
  return results.every(([, happened, expected]) => happened === expected)
}

if (confinementKind() === 'none') {
  throw new Error('This machine cannot confine a worker, so live arms stay unavailable on it')
}
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'harness-confinement-')))
try {
  if (!(await verifyConfinement(root))) {
    process.exitCode = 1
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}

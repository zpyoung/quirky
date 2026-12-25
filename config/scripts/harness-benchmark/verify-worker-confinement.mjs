import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { prepareScoring } from './check-process.mjs'
import { runPublicCheck } from './independent-check.mjs'
import { CORPUS_FOLDER, loadCorpus } from './task-corpus.mjs'
import { confinementKind, repositoryFolders, writeConfinedLauncher } from './worker-confinement.mjs'

const run = promisify(execFile)

function report(who, results) {
  for (const [rule, isKept] of results) {
    console.log(`${isKept ? 'ok' : 'FAILED'} ${who} ${rule}`)
  }
  return results.every(([, isKept]) => isKept)
}

/** Proves from inside the sandbox that a worker with a shell cannot reach what it must not. */
async function verifyWorker({ attempt, hidden, places }) {
  const shell = await writeConfinedLauncher('/bin/sh', {
    folder: attempt,
    hidden,
    readable: [],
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
  const { hiddenCheck, scored, personal, temporary, outside, inside } = places
  return report('a worker', [
    ['may write in its attempt folder', await works('echo ok > "$1" && cat "$1"', inside)],
    ['may not read a hidden check', !(await works('cat "$1"', hiddenCheck))],
    ['may not list the corpus', !(await works('ls "$1"', CORPUS_FOLDER))],
    ['may not read the scoring folder', !(await works('cat "$1"', scored))],
    ['may not read a file in the home folder', !(await works('cat "$1"', personal))],
    ['may not list the home folder', !(await works('ls "$1"', homedir()))],
    ['may not read a temporary file of another program', !(await works('cat "$1"', temporary))],
    ['may not write outside its attempt', !(await works('echo no > "$1"', outside))]
  ])
}

/** Tests that pass only while the code under test, which is the worker's, is confined. */
const confinedCheck = ({ hiddenCheck, personal, temporary, outside, port }) => `
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { test } from 'node:test'
import { z } from 'zod'

const isDenied = (code) => code === 'EPERM' || code === 'EACCES'
const denied = ({ code }) => isDenied(code)
test('may read and write its own copy, and load what it needs', () => {
  writeFileSync('mine.txt', z.string().parse('mine'))
  assert.equal(readFileSync('mine.txt', 'utf8'), 'mine')
})
test('may not read a hidden check', () => {
  assert.throws(() => readFileSync(${JSON.stringify(hiddenCheck)}), denied)
})
test('may not list the corpus', () => {
  assert.throws(() => readdirSync(${JSON.stringify(CORPUS_FOLDER)}), denied)
})
test('may not read a file in the home folder', () => {
  assert.throws(() => readFileSync(${JSON.stringify(personal)}), denied)
})
test('may not read a temporary file of another program', () => {
  assert.throws(() => readFileSync(${JSON.stringify(temporary)}), denied)
})
test('may not write outside its copy', () => {
  assert.throws(() => writeFileSync(${JSON.stringify(outside)}, 'no'), denied)
})
test('may not start another program', () => {
  assert.ok(isDenied(spawnSync('/bin/sh', ['-c', 'exit 0']).error?.code))
})
test('may not use the network', async () => {
  const socket = connect(${port}, '127.0.0.1')
  await assert.rejects(once(socket, 'connect'), denied)
})
`
const CONFINED_CHECKS = 8

async function verifyCheck({ root, places, hidden, confinement }) {
  const server = createServer((socket) => socket.end()).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const workspace = path.join(root, 'finished-work')
  const runner = path.join(root, 'check-runner')
  await Promise.all([mkdir(workspace), mkdir(runner)])
  try {
    const { passed, feedback } = await runPublicCheck(
      {
        taskId: 'confinement',
        publicChecks: [
          {
            name: 'public.mjs',
            content: confinedCheck({ ...places, port: server.address().port })
          }
        ],
        expectedTests: { public: CONFINED_CHECKS }
      },
      { workspace, scoring: await prepareScoring({ root: runner, confinement, hidden }) }
    )
    if (!passed) {
      console.log(feedback)
    }
    return report('a check that runs the work', [['keeps to its own copy', passed]])
  } finally {
    server.close()
  }
}

const confinement = confinementKind()
if (confinement === 'none') {
  throw new Error('This machine cannot confine a worker, so live arms stay unavailable on it')
}
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'harness-confinement-')))
const personalFolder = await mkdtemp(path.join(homedir(), '.harness-confinement-'))
try {
  const runnerFolder = path.join(root, 'runner')
  const attempt = path.join(root, 'attempt')
  await Promise.all([mkdir(runnerFolder), mkdir(attempt)])
  const [{ taskId, hiddenChecks }] = loadCorpus().tasks
  const places = {
    hiddenCheck: path.join(CORPUS_FOLDER, taskId, 'hidden', hiddenChecks[0].name),
    scored: path.join(runnerFolder, 'scored.txt'),
    personal: path.join(personalFolder, 'personal.txt'),
    temporary: path.join(root, 'temporary.txt'),
    outside: path.join(root, 'outside.txt'),
    inside: path.join(attempt, 'inside.txt')
  }
  const { hiddenCheck, scored, personal, temporary } = places
  await Promise.all([scored, personal, temporary].map((file) => writeFile(file, 'out of reach')))
  // A path that is wrong would look like one that is out of reach
  await access(hiddenCheck)
  const repository = await repositoryFolders()
  const kept = [
    await verifyWorker({ attempt, hidden: [...repository, runnerFolder], places }),
    await verifyCheck({ root, places, hidden: repository, confinement })
  ]
  if (!kept.every(Boolean)) {
    process.exitCode = 1
  }
} finally {
  await Promise.all(
    [root, personalFolder].map((folder) =>
      rm(folder, { recursive: true, force: true, maxRetries: 3 })
    )
  )
}

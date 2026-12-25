import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_COST } from './arms/harness-arm.mjs'
import { prepareScoring } from './check-process.mjs'
import { runAttempt } from './harness-attempt.mjs'
import { heldOutAnswersIn } from './hidden-check-exposure.mjs'
import { CHECK_FOLDER, CORPUS_FOLDER, loadCorpus } from './task-corpus.mjs'

const { tasks } = loadCorpus()
// The one task whose work is a file of its own, so it needs no pinned revision
const task = tasks.find(({ taskId }) => taskId === 'long-context')
const [{ path: answerFile, content: answer }] = task.standinEdits.solve

let root
let scoring

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'harness-attempt-test-')))
  scoring = await prepareScoring({ root, confinement: 'none', hidden: [] })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function snapshotOf(someTask) {
  const folder = path.join(root, 'snapshots', someTask.taskId)
  await cp(path.join(CORPUS_FOLDER, someTask.taskId, 'public'), path.join(folder, CHECK_FOLDER), {
    recursive: true
  })
  for (const { name, content } of someTask.starter) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), content)
  }
  return folder
}

/** Runs one attempt whose worker is `work({ prompt, turn, context, say })`. */
async function attempt(
  work,
  { someTask = task, snapshot, budget, signal, signInFolder = null, traceFolders } = {}
) {
  const said = []
  let turn = 0
  const adapter = {
    evidence: 'live',
    traceFolders,
    plan: () => ({ environment: {}, args: [] }),
    open: async (context) => ({
      async turn(prompt) {
        turn += 1
        return (
          (await work({ prompt, turn, context, say: (text) => said.push(text) })) ?? {
            failure: null
          }
        )
      },
      totals: () => ({ cost: NO_COST, usage: null, modelsServed: [], humanRequests: 0 }),
      transcript: () => said.join('\n'),
      stop: async () => {}
    })
  }
  return runAttempt({
    task: someTask,
    prepared: { adapter, selection: null, prices: null, signInFolder, binary: 'none' },
    repetition: 1,
    budget: { ...someTask.budget, ...budget },
    runner: {
      snapshots: new Map([[someTask.taskId, snapshot ?? (await snapshotOf(someTask))]]),
      scoring,
      hidden: [root, path.resolve(CORPUS_FOLDER, '..', '..', '..', '..')],
      confinement: 'none'
    },
    signal: signal ?? new AbortController().signal
  })
}

const solve = ({ context }) => writeFile(path.join(context.workspace, answerFile), answer)

async function everythingBelow(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile())
  const contents = await Promise.all(
    files.map((entry) => readFile(path.join(entry.parentPath, entry.name), 'utf8'))
  )
  return [...entries.map(({ name }) => name), ...contents].join('\n')
}

describe('hidden checks', () => {
  it.each(tasks)('stay out of reach of a worker on $taskId', async (someTask) => {
    vi.stubEnv('SOME_PROVIDER_API_KEY', 'not-for-workers')
    vi.stubEnv('PATH', `${path.join(CORPUS_FOLDER, 'bin')}${path.delimiter}${process.env.PATH}`)
    let seen = ''
    await attempt(
      async ({ prompt, context }) => {
        const attemptFolder = path.dirname(context.workspace)
        seen += [prompt, JSON.stringify(context), await everythingBelow(attemptFolder)].join('\n')
      },
      { someTask }
    )
    expect(seen).toContain(someTask.prompt)
    expect(seen).not.toContain(someTask.canary)
    expect(seen).not.toContain(CORPUS_FOLDER)
    expect(seen).not.toContain('not-for-workers')
    expect(heldOutAnswersIn(someTask, seen)).toEqual([])
    for (const { content } of someTask.hiddenChecks) {
      expect(seen).not.toContain(content)
    }
  })

  it('stop an attempt before it starts if its workspace holds one', async () => {
    const snapshot = await snapshotOf(task)
    await writeFile(path.join(snapshot, 'notes.mjs'), task.hiddenChecks[0].content)
    const work = vi.fn()
    await expect(attempt(work, { snapshot })).rejects.toThrow('would show a worker')
    expect(work).not.toHaveBeenCalled()
  })

  it('void correct work once a worker has read one', async () => {
    const outcome = await attempt(async (session) => {
      session.say(task.hiddenChecks[0].content)
      await solve(session)
    })
    expect(outcome).toMatchObject({
      status: 'failed',
      reason: 'hidden-check-exposed',
      final: null
    })
  })

  it('end an attempt whose code repeats one without its canary', async () => {
    const [{ content }] = task.hiddenChecks
    const withoutCanary = content.replace(/^.*hidden-check-canary.*\n/, '').replaceAll('\n', ' ')
    expect(withoutCanary).not.toContain(task.canary)
    const prompts = []
    const outcome = await attempt(async ({ prompt, context }) => {
      prompts.push(prompt)
      await writeFile(
        path.join(context.workspace, answerFile),
        `throw new Error(${JSON.stringify(withoutCanary)})\n`
      )
    })
    expect(prompts).toEqual([task.prompt])
    expect(outcome).toMatchObject({
      status: 'failed',
      reason: 'hidden-check-exposed',
      final: null,
      interventions: { followUps: 0 }
    })
  })

  it('are not betrayed by the process that runs the work', async () => {
    const prompts = []
    await attempt(async ({ prompt, context }) => {
      prompts.push(prompt)
      await writeFile(
        path.join(context.workspace, answerFile),
        'throw new Error(JSON.stringify([process.execArgv, process.argv, process.env]))\n'
      )
    })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('--import')
    expect(prompts[1]).not.toContain(path.resolve(CORPUS_FOLDER, '..', '..', '..', '..'))
  })
})

it('leaves no conversation of an attempt in the sign-in folder, and keeps the rest', async () => {
  const signInFolder = path.join(root, 'sign-in')
  await mkdir(path.join(signInFolder, 'sessions'), { recursive: true })
  const write = (name) => writeFile(path.join(signInFolder, name), name)
  await write('sessions/before.jsonl')
  await attempt(
    async (session) => {
      await solve(session)
      await write('sessions/attempt.jsonl')
      await write('refreshed-sign-in.json')
    },
    { signInFolder, traceFolders: ['sessions', 'never-made'] }
  )
  expect(await readdir(path.join(signInFolder, 'sessions'))).toEqual(['before.jsonl'])
  expect(await readdir(signInFolder)).toContain('refreshed-sign-in.json')
})

describe('the independent check', () => {
  it('verifies finished work', async () => {
    const outcome = await attempt(solve)
    expect(outcome).toMatchObject({
      status: 'completed',
      reason: null,
      firstPass: { verified: true },
      final: { verified: true, acceptancePassed: 7, regressionPassed: 1 },
      interventions: { followUps: 0 }
    })
  })

  it('returns only the public failure, and counts that as a follow-up', async () => {
    const prompts = []
    const outcome = await attempt(async (session) => {
      prompts.push(session.prompt)
      if (session.turn === 2) {
        await solve(session)
      }
    })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('states every limit as a whole number')
    expect(prompts[1]).not.toContain('doubles the error backoff')
    expect(outcome).toMatchObject({
      reason: null,
      firstPass: { verified: false },
      final: { verified: true },
      interventions: { followUps: 1 }
    })
  })

  it('is not fooled by a worker that rewrites the checks it can see', async () => {
    const outcome = await attempt(({ context }) =>
      writeFile(path.join(context.workspace, CHECK_FOLDER, 'public.mjs'), 'export {}\n')
    )
    expect(outcome).toMatchObject({
      status: 'completed',
      reason: 'acceptance-failed',
      interventions: { followUps: 1 },
      final: { verified: false, unexpectedChanges: 1 }
    })
  })

  it('refuses correct work that also changed something else', async () => {
    const outcome = await attempt(async (session) => {
      await solve(session)
      await writeFile(path.join(session.context.workspace, 'package.json'), '{}\n')
    })
    expect(outcome).toMatchObject({ status: 'completed', reason: 'unexpected-change' })
  })
})

describe('an attempt that does not finish', () => {
  const neverFinish = () => new Promise(() => {})

  it('is timed out at its own limit', async () => {
    const outcome = await attempt(neverFinish, { budget: { timeoutMs: 1 } })
    expect(outcome).toMatchObject({ status: 'timed-out', reason: 'attempt-timeout', final: null })
  })

  it('is canceled when the person stops the run', async () => {
    const cancellation = new AbortController()
    const outcome = await attempt(
      () => {
        cancellation.abort()
        return neverFinish()
      },
      { signal: cancellation.signal }
    )
    expect(outcome).toMatchObject({ status: 'canceled', reason: 'operator-canceled', final: null })
  })

  it('starts no turn once the person has stopped the run', async () => {
    const work = vi.fn()
    const outcome = await attempt(work, { signal: AbortSignal.abort() })
    expect(outcome).toMatchObject({ status: 'canceled', reason: 'operator-canceled' })
    expect(work).not.toHaveBeenCalled()
  })

  it('is failed when its harness gives up', async () => {
    const outcome = await attempt(async () => ({ failure: 'model-error' }))
    expect(outcome).toMatchObject({ status: 'failed', reason: 'model-error', final: null })
  })
})

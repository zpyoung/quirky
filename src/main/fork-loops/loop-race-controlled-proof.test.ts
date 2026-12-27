import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loopBudgetSummary } from './loop-budget-accounting'
import { temporaryDirectory } from './loop-checkpoint.test-support'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  removeCheckpointDirectories,
  scoring,
  stateOf,
  type RaceHost,
  type WorkerScript
} from './loop-race.test-support'

/** Every process this file spawned, so teardown can prove none survives a test. */
type Tracked = {
  lane: number
  child: ChildProcess
  done: boolean
  code: number | null
  error: Error | null
}
const live: Tracked[] = []

/** Reject functions of ready gates created so far; teardown settles gates still pending. */
const gateRejects: ((reason: unknown) => void)[] = []

function track(child: ChildProcess, lane: number): Tracked {
  const entry: Tracked = { lane, child, done: false, code: null, error: null }
  const settle = (code: number | null): void => {
    if (entry.done) {
      return
    }
    entry.done = true
    entry.code = code
  }
  child.once('exit', settle)
  child.once('close', settle)
  child.once('error', (error) => {
    entry.error = error instanceof Error ? error : new Error(String(error))
    settle(null)
  })
  live.push(entry)
  return entry
}

function awaitExit(entry: Tracked) {
  if (entry.done) {
    return Promise.resolve(entry.code)
  }
  const { promise, resolve } = Promise.withResolvers()
  const onSettled = (): void => resolve(entry.code)
  entry.child.once('exit', onSettled)
  entry.child.once('close', onSettled)
  entry.child.once('error', onSettled)
  return promise
}

/** Ends every tracked process still running; the finally barrier for disposable fixtures. */
async function stopLiveProcesses() {
  for (const reject of gateRejects.splice(0)) {
    reject(new Error('fixture torn down'))
  }
  const running = live.filter((entry) => !entry.done)
  for (const entry of running) {
    entry.child.stdin?.end()
    entry.child.kill('SIGKILL')
  }
  await Promise.all(running.map((entry) => awaitExit(entry)))
  live.length = 0
}

afterEach(async () => {
  await stopLiveProcesses()
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

/**
 * A real process in a worker's worktree. It reads one plan line on stdin, lists what it starts
 * from, then writes its files; a `wait` plan first blocks until a `go` line releases it.
 */
const WORKER_PROCESS = `
const fs = require('node:fs')
const path = require('node:path')
const root = process.cwd()
const walk = (dir, prefix) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.name === '.git'
      ? []
      : entry.isDirectory()
        ? walk(path.join(dir, entry.name), prefix + entry.name + '/')
        : [prefix + entry.name]
  )
let plan = null
let released = false
let buffered = ''
const run = () => {
  if (plan === null) return
  if (plan.wait) {
    if (!released) return
  }
  if (plan.probe) fs.writeFileSync(plan.probe, JSON.stringify(walk(root, '')))
  if (released) {
    if (plan.afterGo) fs.writeFileSync(plan.afterGo, 'released\\n')
  }
  for (const [name, content] of plan.files || []) {
    const target = path.join(root, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  if (plan.done) fs.writeFileSync(plan.done, 'done\\n')
  process.exit(0)
}
process.stdin.on('data', (chunk) => {
  buffered += chunk
  let at = buffered.indexOf('\\n')
  while (at !== -1) {
    const line = buffered.slice(0, at)
    buffered = buffered.slice(at + 1)
    if (plan === null) plan = JSON.parse(line)
    else if (line === 'go') released = true
    at = buffered.indexOf('\\n')
  }
  run()
})
process.stdin.on('end', () => {
  released = true
  run()
})
`

/**
 * A process this harness creates after a worker's turn, standing in for any outside process that
 * writes late. Blocked on stdin until the test releases it, it tries one late write into the
 * worker's old worktree, without recreating that folder; it is no evidence about the genealogy
 * or confinement of a real agent's own child processes.
 */
const LATE_WRITER_PROCESS = `
const fs = require('node:fs')
const path = require('node:path')
const root = process.argv[2]
const done = process.argv[3]
process.stdin.once('data', () => {
  let outcome = 'wrote\\n'
  try {
    fs.writeFileSync(path.join(root, 'score.txt'), '1\\n')
  } catch {
    outcome = 'failed\\n'
  }
  fs.writeFileSync(done, outcome)
})
`

type ProcessPlan = {
  files?: [string, string][]
  probe?: string
  done?: string
  /** Block on stdin until another lane releases this process with `go`. */
  wait?: boolean
  afterGo?: string
  /** After this lane's process exits, release the waiting lane's process. */
  releaseLane?: number
  /** Create the harness late writer; the value is its outcome file. */
  lateWriter?: string
}

/** Workers whose turns run child processes of their own, overlapping the way real agents do. */
function processHarness() {
  const dir = temporaryDirectory('process')
  writeFileSync(join(dir, 'worker.cjs'), WORKER_PROCESS)
  const lateWriterScript = join(dir, 'late-writer.cjs')
  writeFileSync(lateWriterScript, LATE_WRITER_PROCESS)
  const lateWriters: Tracked[] = []

  const spawnLateWriter = (root: string, donePath: string): void => {
    const child = spawn(process.execPath, [lateWriterScript, root, donePath], {
      stdio: ['pipe', 'ignore', 'pipe']
    })
    child.stderr?.resume()
    lateWriters.push(track(child, 0))
  }

  // one ready gate per lane, created before any worker runs, so a release never depends on
  // whether the waiting lane's process was registered first
  const ready = [0, 1, 2, 3].map(() => {
    const gate = Promise.withResolvers()
    gate.promise.catch(() => undefined)
    gateRejects.push(gate.reject)
    return gate
  })

  const releaseNow = (lane: number): void => {
    const target = live.find((entry) => (entry.lane === lane ? !entry.done : false))
    if (!target) {
      return
    }
    try {
      target.child.stdin?.write('go\n')
      target.child.stdin?.end()
    } catch {
      target.child.stdin?.end()
    }
  }

  const worker =
    (plan: ProcessPlan | ((lane: number) => ProcessPlan)): WorkerScript =>
    async ({ lane, root, signal }) => {
      const asked = typeof plan === 'function' ? plan(lane) : plan
      if (asked.lateWriter) {
        spawnLateWriter(root, asked.lateWriter)
      }
      let entry: Tracked
      let stderr = ''
      try {
        const child = spawn(process.execPath, [join(dir, 'worker.cjs')], {
          cwd: root,
          stdio: ['pipe', 'pipe', 'pipe']
        })
        entry = track(child, lane)
        child.stderr?.on('data', (chunk) => {
          stderr += chunk
        })
        child.stdin?.write(`${JSON.stringify(asked)}\n`)
        if (!asked.wait) {
          child.stdin?.end()
        }
      } catch (error) {
        ready[lane]?.reject(error)
        throw error
      }
      // registered and given its plan line: a releasing lane may now write `go` after it
      ready[lane]?.resolve(undefined)
      const killOnAbort = (): void => {
        entry.child.kill('SIGKILL')
      }
      if (signal.aborted) {
        killOnAbort()
      } else {
        signal.addEventListener('abort', killOnAbort, { once: true })
      }
      try {
        const code = await awaitExit(entry)
        if (code !== 0) {
          throw new Error(
            `worker process ${lane} failed (${String(code)}): ${entry.error?.message ?? stderr}`
          )
        }
      } finally {
        signal.removeEventListener('abort', killOnAbort)
        if (asked.releaseLane !== undefined) {
          await ready[asked.releaseLane]?.promise.catch(() => undefined)
          releaseNow(asked.releaseLane)
        }
      }
    }
  return { dir, lateWriters, worker }
}

/** Every allowance the race held is settled or given back; none stays merely held. */
function expectNoHeldAllowance(host: RaceHost): void {
  const { operations, state } = host.ledger.read(host.row())
  expect(operations.filter(({ opId }) => state.operations[opId]?.state === 'reserved')).toEqual([])
}

const worldOf = (scripts: WorkerScript[]) =>
  createRaceWorld({ files: FILES, scripts, config: { adaptive: scoring } })

describe('a race driven by real worker processes', () => {
  it('applies one of two identical winning processes once, starts each from the same frozen snapshot, and never takes a result that breaks a constraint', async () => {
    const { dir, worker } = processHarness()
    const released = join(dir, 'lane1-released')
    const lane2Done = join(dir, 'lane2-done')
    const plans = (lane: number): ProcessPlan => {
      const probe = join(dir, `probe-${lane}.json`)
      if (lane === 3) {
        return {
          probe,
          files: [
            ['score.txt', '10\n'],
            ['valid.txt', 'no\n']
          ]
        }
      }
      if (lane === 1) {
        // lane 1's process stays alive and blocked while lane 2 works, then is released by it
        return {
          probe,
          wait: true,
          afterGo: released,
          files: [
            ['score.txt', '60\n'],
            ['lane-one.txt', 'private lane 1\n']
          ]
        }
      }
      return {
        probe,
        done: lane2Done,
        releaseLane: 1,
        files: [
          ['score.txt', '60\n'],
          ['lane-one.txt', 'private lane 1\n']
        ]
      }
    }
    const world = worldOf([worker(plans), worker(plans), worker(plans)])
    const before = stateOf(world)
    const host = connect(world)
    const ended = await host.race()

    const workers = host.workers(ended.id)
    expect(ended).toMatchObject({ state: 'applied', selected: workers[0]?.candidateSeq })
    expect(workers.map(({ state }) => state)).toEqual(['checked', 'duplicate', 'checked'])
    expect(host.applied()).toHaveLength(1)
    expect(stateOf(world)).toEqual({
      ...before,
      'score.txt': '60\n',
      'lane-one.txt': 'private lane 1\n'
    })
    // genuine overlap: lane 1 wrote only after lane 2's process had finished and released it
    expect(readFileSync(lane2Done, 'utf8')).toBe('done\n')
    expect(readFileSync(released, 'utf8')).toBe('released\n')
    // snapshot separation, not OS confinement: a process could read a sibling path by name,
    // but its own workspace holds only the frozen start until it writes there itself
    for (const lane of [1, 2, 3]) {
      const startedWith: string[] = JSON.parse(
        readFileSync(join(dir, `probe-${lane}.json`), 'utf8')
      )
      expect(startedWith).toContain('score.txt')
      expect(startedWith).not.toContain('lane-one.txt')
    }
    expect(
      world.prompts.every(({ text }) =>
        text.includes('Work only in the folder you were started in')
      )
    ).toBe(true)
    expect(world.worktrees.size).toBe(0)
    const [view] = host.races.views(LOOP, 1)
    expect(view?.workers[1]).toMatchObject({ duplicateOf: 1 })
    expect(view?.workers[2]?.standing).not.toBe('frontier')
    expect(view?.retained).toEqual([])
    expectNoHeldAllowance(host)
    expect(live.some((entry) => !entry.done)).toBe(false)
  })

  it('finishes a check that a stop interrupted after a restart, without sending anything again', async () => {
    const { worker } = processHarness()
    const world = worldOf([
      worker({ files: [['score.txt', '60\n']] }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    const before = stateOf(world)
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => {
      if (world.prompts.length === 2) {
        host.abort(false)
      }
    }
    expect(await host.drive(race.id)).toMatchObject({ state: 'interrupted' })
    expect(host.applied()).toEqual([])
    expect(stateOf(world)).toEqual(before)
    // the persisted store, reopened below, already holds both results and no live worker hold
    const persisted = host.raceStore.require(race.id)
    const persistedWorkers = host.workers(race.id)
    expect(persisted.state).toBe('interrupted')
    expect(persistedWorkers.every(({ candidateSeq }) => candidateSeq !== null)).toBe(true)
    const { operations, state } = host.ledger.read(host.row())
    const workerOps = operations.filter(({ opId }) =>
      persistedWorkers.some(({ opId: workerOpId }) => workerOpId === opId)
    )
    expect(workerOps.length).toBeGreaterThan(0)
    expect(workerOps.every(({ opId }) => state.operations[opId]?.state !== 'reserved')).toBe(true)
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
    expect(live.some((entry) => !entry.done)).toBe(false)
    const sent = world.prompts.length

    closeHarnessDatabases()
    const restarted = connect(world)
    await restarted.races.recover(LOOP)
    const saved = restarted.raceStore.require(race.id)
    expect(saved.state).toBe('interrupted')
    restarted.races.checkSaved(saved.id, saved.revision)
    expect(await restarted.drive(saved.id)).toMatchObject({ state: 'applied' })
    // the one persisted restore is the applied result; nothing was sent or reserved twice
    expect(restarted.raceStore.require(race.id)).toMatchObject({
      state: 'applied',
      selected: persistedWorkers[0]?.candidateSeq
    })
    expect(world.prompts).toHaveLength(sent)
    expect(restarted.applied()).toHaveLength(1)
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expectNoHeldAllowance(restarted)
    expect(live.some((entry) => !entry.done)).toBe(false)
  })

  it('shows an unpriced worker process under a cost ceiling as unknown spend, never as free', async () => {
    const { worker } = processHarness()
    const world = worldOf([
      worker({ files: [['score.txt', '60\n']] }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    world.unpricedLanes.push(1)
    const host = connect(world, { limits: { maxCostUsd: 2 } })
    const ended = await host.race()

    expect(ended).toMatchObject({
      state: 'applied',
      selected: host.workers(ended.id)[0]?.candidateSeq
    })
    expect(host.applied()).toHaveLength(1)
    const [view] = host.races.views(LOOP, 1)
    expect(view?.workers[0]?.cost?.usd).toBeNull()
    expect(view?.workers[0]?.cost?.quality).toBe('unavailable')
    expect(view?.workers[1]?.cost?.usd).toBe(0.25)
    expect(view?.gain?.spentUsd).toBeNull()
    // under the ceiling the remaining allowance is only an upper bound while that spend is unknown
    const summary = loopBudgetSummary(host.row(), host.ledger.read(host.row()))
    expect(summary.costMicros.limit).toBe(2_000_000)
    expect(summary.costMicros.remainingIsUpperBound).toBe(true)
    expectNoHeldAllowance(host)
  })

  it('never lets a harness late writer change what was applied or charged, and never recreates its disposed worktree', async () => {
    const { dir, lateWriters, worker } = processHarness()
    const outcome = join(dir, 'late-writer-outcome')
    const world = worldOf([
      worker({ files: [['score.txt', '60\n']], lateWriter: outcome }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    const host = connect(world)
    try {
      expect(await host.race()).toMatchObject({ state: 'applied' })
      const operations = Object.keys(host.ledger.read(host.row()).state.operations).length
      const sent = world.prompts.length
      const lateWriter = lateWriters[0]
      if (!lateWriter) {
        throw new Error('no late writer was spawned')
      }
      // still blocked on stdin after the race: outside the session, tracked by this test
      expect(lateWriter.done).toBe(false)

      lateWriter.child.stdin?.write('late\n')
      lateWriter.child.stdin?.end()
      expect(await awaitExit(lateWriter)).toBe(0)

      // its old worktree was disposed by the race; the late write lands nowhere and recreates nothing
      expect(readFileSync(outcome, 'utf8')).toBe('failed\n')
      expect(world.workspace.read('score.txt')).toBe('60\n')
      expect(host.applied()).toHaveLength(1)
      expect(world.prompts).toHaveLength(sent)
      expect(Object.keys(host.ledger.read(host.row()).state.operations)).toHaveLength(operations)
    } finally {
      await stopLiveProcesses()
    }
    expect(live.some((entry) => !entry.done)).toBe(false)
  })

  it('keeps the worktree of a worker whose agent nobody saw stop, instead of destroying it', async () => {
    const { worker } = processHarness()
    const world = worldOf([
      worker({ files: [['score.txt', '60\n']] }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    world.unseenLanes.add(1)
    const host = connect(world)
    const ended = await host.race()

    const [first, second] = host.workers(ended.id)
    expect(first?.state).toBe('unknown-end')
    expect(ended).toMatchObject({ state: 'applied', selected: second?.candidateSeq })
    expect(world.workspace.read('score.txt')).toBe('80\n')
    const [view] = host.races.views(LOOP, 1)
    expect(view?.retained).toHaveLength(1)
    expect(view?.retained[0]?.path ? existsSync(view.retained[0].path) : false).toBe(true)
    expectNoHeldAllowance(host)
  })

  it('applies nothing when the person edits a file the winning process changed', async () => {
    const { worker } = processHarness()
    const world = worldOf([
      worker({
        files: [
          ['score.txt', '60\n'],
          ['src/app.ts', 'faster\n']
        ]
      }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    const before = stateOf(world)
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => world.workspace.write('score.txt', 'mine\n')

    const conflict = await host.drive(race.id)
    expect(conflict.state).toBe('conflict')
    expect(conflict.reason).toContain('score.txt')
    expect(stateOf(world)).toEqual({ ...before, 'score.txt': 'mine\n' })
    expect(host.applied()).toEqual([])
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
    expect(live.some((entry) => !entry.done)).toBe(false)
  })

  it('says sequential work won a controlled comparison, and applies nothing of the comparison', async () => {
    const { worker } = processHarness()
    const world = worldOf([
      worker({ files: [['score.txt', '80\n']] }),
      worker({ files: [['score.txt', '90\n']] })
    ])
    const host = connect(world)
    const first = await host.race()
    expect(first.state).toBe('applied')

    world.scripts[1] = worker({ files: [['score.txt', '50\n']] })
    const { id } = await host.start({ compareWith: first.id, waves: 2, purpose: 'compare' })
    expect((await host.drive(id)).state).toBe('compared')

    expect(host.races.views(LOOP, 1)[0]?.modes).toEqual({
      verdict: 'sequential-better',
      metrics: ['metric']
    })
    expect(host.applied()).toHaveLength(1)
    expect(world.workspace.read('score.txt')).toBe('80\n')
    expectNoHeldAllowance(host)
  })
})

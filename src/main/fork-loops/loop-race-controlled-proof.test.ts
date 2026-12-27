import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

/** A real process in a worker's worktree: lists what it starts from, then writes its plan's files. */
const WORKER_PROCESS = `
const fs = require('node:fs')
const path = require('node:path')
const plan = JSON.parse(fs.readFileSync(0, 'utf8'))
const root = process.cwd()
const walk = (dir, prefix) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.name === '.git'
      ? []
      : entry.isDirectory()
        ? walk(path.join(dir, entry.name), prefix + entry.name + '/')
        : [prefix + entry.name]
  )
if (plan.probe) fs.writeFileSync(plan.probe, JSON.stringify(walk(root, '')))
for (const [name, content] of plan.files || []) {
  const target = path.join(root, name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
}
if (plan.grandchild) {
  const child = require('node:child_process').spawn(
    process.execPath,
    [plan.grandchild.script, plan.grandchild.flag, plan.grandchild.done, root],
    { detached: true, stdio: 'ignore' }
  )
  child.unref()
}
`

/** An untracked process a worker leaves behind; it writes only once its flag file appears. */
const GRANDCHILD_PROCESS = `
const fs = require('node:fs')
const path = require('node:path')
const flag = process.argv[2]
const done = process.argv[3]
const root = process.argv[4]
const until = Date.now() + 60000
const tick = () => {
  if (fs.existsSync(flag)) {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(path.join(root, 'score.txt'), '1\\n')
    fs.writeFileSync(done, 'done\\n')
    return
  }
  if (until - Date.now() > 0) setTimeout(tick, 20)
}
tick()
`

type ProcessPlan = {
  files?: [string, string][]
  probe?: string
  grandchild?: { script: string; flag: string; done: string }
}

/** A worker whose turn runs a child process in its worktree, as a real agent's tools would. */
function processHarness() {
  const dir = temporaryDirectory('process')
  writeFileSync(join(dir, 'worker.cjs'), WORKER_PROCESS)
  const grandchildScript = join(dir, 'grandchild.cjs')
  writeFileSync(grandchildScript, GRANDCHILD_PROCESS)
  const worker =
    (plan: ProcessPlan | ((lane: number) => ProcessPlan)): WorkerScript =>
    ({ lane, root }) => {
      const asked = typeof plan === 'function' ? plan(lane) : plan
      const result = spawnSync(process.execPath, [join(dir, 'worker.cjs')], {
        cwd: root,
        input: JSON.stringify(asked),
        encoding: 'utf8'
      })
      if (result.status !== 0) {
        throw new Error(`worker process ${lane} failed: ${result.stderr}`)
      }
    }
  return { dir, grandchildScript, worker }
}

/** Every allowance the race held is settled or given back; none stays merely held. */
function expectNoHeldAllowance(host: RaceHost): void {
  const { operations, state } = host.ledger.read(host.row())
  expect(operations.filter(({ opId }) => state.operations[opId]?.state === 'reserved')).toEqual([])
}

const worldOf = (scripts: WorkerScript[]) =>
  createRaceWorld({ files: FILES, scripts, config: { adaptive: scoring } })

describe('a race driven by real worker processes', () => {
  it('applies one of two identical winning processes once, keeps sibling files out of the others, and never takes a result that breaks a constraint', async () => {
    const { dir, worker } = processHarness()
    const plans = (lane: number): ProcessPlan => {
      const probe = join(dir, `probe-${lane}.json`)
      return lane === 3
        ? {
            probe,
            files: [
              ['score.txt', '10\n'],
              ['valid.txt', 'no\n']
            ]
          }
        : {
            probe,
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
    const sent = world.prompts.length

    closeHarnessDatabases()
    const restarted = connect(world)
    await restarted.races.recover(LOOP)
    const saved = restarted.raceStore.require(race.id)
    restarted.races.checkSaved(saved.id, saved.revision)
    expect(await restarted.drive(saved.id)).toMatchObject({ state: 'applied' })
    expect(world.prompts).toHaveLength(sent)
    expect(restarted.applied()).toHaveLength(1)
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expectNoHeldAllowance(restarted)
  })

  it('shows an unpriced worker process as unknown spend, never as free', async () => {
    const { worker } = processHarness()
    const world = worldOf([
      worker({ files: [['score.txt', '60\n']] }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    world.unpricedLanes.push(1)
    const host = connect(world)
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
    expectNoHeldAllowance(host)
  })

  it('never lets an untracked grandchild process change what was applied or charged', async () => {
    const { dir, grandchildScript, worker } = processHarness()
    const flag = join(dir, 'go')
    const done = join(dir, 'done')
    const world = worldOf([
      worker({
        files: [['score.txt', '60\n']],
        grandchild: { script: grandchildScript, flag, done }
      }),
      worker({ files: [['score.txt', '80\n']] })
    ])
    const host = connect(world)
    expect(await host.race()).toMatchObject({ state: 'applied' })
    const operations = Object.keys(host.ledger.read(host.row()).state.operations).length
    const sent = world.prompts.length

    // a detached process cannot be driven by fake timers, so the test waits on its done file
    writeFileSync(flag, 'go\n')
    await vi.waitFor(() => expect(existsSync(done)).toBe(true), { timeout: 20_000 })

    expect(world.workspace.read('score.txt')).toBe('60\n')
    expect(host.applied()).toHaveLength(1)
    expect(world.prompts).toHaveLength(sent)
    expect(Object.keys(host.ledger.read(host.row()).state.operations)).toHaveLength(operations)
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

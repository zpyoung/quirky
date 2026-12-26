import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { isRaceOpen, isRaceWaiting } from '../../shared/fork-loops/loop-race'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  removeCheckpointDirectories,
  scores,
  scoring,
  stateOf,
  type RaceWorld
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const WAIT = { timeout: 20_000 }

const world = (): RaceWorld =>
  createRaceWorld({
    files: FILES,
    scripts: [scores(60, { 'src/app.ts': 'faster\n' }), scores(80)],
    config: { adaptive: scoring }
  })

type Database = Parameters<
  NonNullable<NonNullable<Parameters<typeof connect>[1]>['diesAfterCommit']>
>[0]

/** Dies after the commit that stores step `at` of the race; steps are counted from one. */
function dyingAt(at: number) {
  let steps = 0
  let last = '[[],[],[],[]]'
  const stored = (database: Database): string =>
    JSON.stringify([
      database.prepare('SELECT id, state, revision FROM loop_races').all(),
      database.prepare('SELECT lane, state FROM loop_race_workers').all(),
      database.prepare('SELECT marker, state FROM loop_race_workspaces').all(),
      database.prepare('SELECT seq, state FROM restores').all()
    ])
  return {
    steps: () => steps,
    diesAfterCommit: (database: Database): boolean => {
      const now = stored(database)
      if (now === last) {
        return false
      }
      last = now
      steps += 1
      return steps === at
    }
  }
}

describe('a host that dies during a race', () => {
  it('neither repeats nor loses anything, whichever step it had just stored', async () => {
    const whole = dyingAt(Number.POSITIVE_INFINITY)
    const reference = await connect(world(), whole).race()
    expect(reference.state).toBe('applied')
    expect(whole.steps()).toBeGreaterThan(25)
    const endings = new Set<string>()

    for (let step = 1; step <= whole.steps(); step += 1) {
      const place = world()
      const before = stateOf(place)
      const winner = { ...before, 'score.txt': '60\n', 'src/app.ts': 'faster\n' }
      const dying = connect(place, dyingAt(step))
      await dying.race().catch(() => undefined)
      expect(dying.database.isDead, `step ${step}`).toBe(true)

      const host = connect(place)
      await host.races.recover(LOOP)
      const [race] = host.raceStore.list(LOOP)
      const at = `step ${step}, ${race?.state}: ${race?.reason}`
      if (!race) {
        throw new Error(`the race is gone at ${at}`)
      }
      endings.add(race.state)
      expect(isRaceWaiting(race) || !isRaceOpen(race), at).toBe(true)

      const sentTo = place.prompts.map(({ opId }) => opId)
      expect(new Set(sentTo).size, at).toBe(sentTo.length)
      expect(
        place.agents.filter(({ isAlive }) => isAlive),
        at
      ).toEqual([])
      const isApplied = race.state === 'applied'
      expect(stateOf(place), at).toEqual(isApplied ? winner : before)
      expect(host.applied(), at).toHaveLength(isApplied ? 1 : 0)

      // every hold is either back, or belongs to a worker that was really sent something
      const { operations, state } = host.ledger.read(host.row())
      const open = operations.filter(({ opId }) => state.operations[opId]?.state === 'reserved')
      expect(open, at).toEqual([])
      const uncertain = host
        .workers(race.id)
        .filter(({ opId }) => state.operations[opId]?.state === 'uncertain')
      expect(
        uncertain.every(({ ran }) => ran !== null),
        at
      ).toBe(true)

      const [view] = host.races.views(LOOP, 1)
      const left = [...place.worktrees.values()].map(({ path }) => path)
      expect(view?.retained.map(({ path }) => path).toSorted(), at).toEqual(left.toSorted())

      if (race.state === 'interrupted' && race.startMeasured) {
        const hasResults = host
          .workers(race.id)
          .some(({ state: at }) => at === 'submitted' || at === 'checked')
        if (hasResults) {
          const sent = place.prompts.length
          host.races.checkSaved(race.id, race.revision)
          const checked = await host.drive(race.id)
          expect(['applied', 'kept'], at).toContain(checked.state)
          expect(place.prompts, at).toHaveLength(sent)
          expect(host.applied(), at).toHaveLength(checked.state === 'applied' ? 1 : 0)
          continue
        }
      }
      if (isRaceOpen(race)) {
        await host.races.end(race.id, race.revision, 'cancelled')
      }
      await expect(host.start(), at).resolves.toMatchObject({ state: 'requested' })
    }
    expect(endings).toEqual(new Set(['interrupted', 'needs-choice', 'applied']))
  }, 240_000)

  it('does not claim that applied files are the checked ones before it has compared them', async () => {
    const place = world()
    const dying = connect(place, {
      diesAfterCommit: (database) =>
        database.prepare("SELECT id FROM loop_races WHERE state = 'applied'").get() !== undefined
    })
    await dying.race().catch(() => undefined)
    const host = connect(place)
    await host.races.recover(LOOP)
    expect(host.raceStore.list(LOOP)[0]).toMatchObject({
      state: 'applied',
      reason: expect.stringContaining('stopped before it could tell')
    })
    expect(host.applied()).toHaveLength(1)
  })

  it("leaves a worker's worktree alone when someone went on working in it", async () => {
    const place = world()
    const dying = connect(place, {
      diesAfterCommit: (database) =>
        database.prepare("SELECT lane FROM loop_race_workers WHERE state = 'submitted'").get() !==
        undefined
    })
    await dying.race().catch(() => undefined)
    const host = connect(place)
    const [race] = host.raceStore.list(LOOP)
    const lane = host.workers(race?.id ?? '').find(({ state }) => state === 'submitted')?.lane
    const row = host.raceStore
      .workspaces(race?.id ?? '')
      .find((candidate) => candidate.use === 'worker' && candidate.lane === lane)
    const mine = join(row?.path ?? '', 'mine.txt')
    writeFileSync(mine, 'an hour of work')
    await host.races.recover(LOOP)
    expect(readFileSync(mine, 'utf8')).toBe('an hour of work')
    expect(host.races.views(LOOP, 1)[0]?.retained).toContainEqual({
      path: row?.path,
      reason: 'its files changed after Quirky saved them'
    })
  })

  it('leaves a worktree alone that is no longer the one it made', async () => {
    const place = world()
    const dying = connect(place, dyingAt(1000))
    const race = await dying.start()
    place.scripts[0] = async () => {
      await vi.waitFor(() => expect(place.prompts).toHaveLength(2), WAIT)
      dying.database.isDead = true
    }
    // saved files would show whose work a worktree holds, whatever its comment says
    place.scripts[1] = () =>
      vi.waitFor(() => expect(dying.database.isDead).toBe(true), WAIT).then(() => undefined)
    await dying.drive(race.id).catch(() => undefined)
    const paths = [...place.worktrees.values()].map(({ path }) => path)
    expect(paths).toHaveLength(2)
    for (const row of place.worktrees.values()) {
      row.comment = 'my own notes'
    }
    const host = connect(place)
    await host.races.recover(LOOP)
    expect(place.worktrees.size).toBe(2)
    expect(host.races.views(LOOP, 1)[0]?.retained).toHaveLength(2)
  })

  it('ends every agent when the host itself fails, and can still use what they left', async () => {
    const place = world()
    place.scripts[0] = ({ write }) => {
      write('score.txt', '60\n')
      return 'hangs'
    }
    place.scripts[1] = async () => {
      await vi.waitFor(() => expect(place.prompts).toHaveLength(2), WAIT)
      throw new Error('the observer broke')
    }
    const host = connect(place)
    const { id } = await host.start()
    await expect(host.drive(id)).rejects.toThrow('the observer broke')
    expect(place.agents.map(({ isAlive }) => isAlive)).toEqual([false, false])
    const broken = host.raceStore.require(id)
    expect(broken).toMatchObject({
      state: 'interrupted',
      reason: 'The race broke off: the observer broke'
    })
    expect(host.workers(id).map(({ state }) => state)).toEqual(['submitted', 'failed'])
    expect(host.races.views(LOOP, 1)[0]?.retained).toHaveLength(1)

    host.races.checkSaved(id, broken.revision)
    expect(await host.drive(id)).toMatchObject({ state: 'applied' })
    expect(place.workspace.read('score.txt')).toBe('60\n')
    expect(place.prompts).toHaveLength(2)
  })
})

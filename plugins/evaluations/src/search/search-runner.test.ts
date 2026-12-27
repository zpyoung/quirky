import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import { shortlistFreezeDigest, type SearchObjective } from '../evidence/search-objective'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords, readableSeal } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { deliver, scoreOf, ScriptedSearch, simulated } from './scripted-search.fixture'
import { searchRequestSchema } from './search-ports'
import { advanceSearch, cancelSearch, createSearch, freezeSearch } from './search-runner'
import {
  artifact,
  BASELINE,
  BASELINE_SCORE,
  objectiveWith,
  POLICY,
  type Result
} from './search-scenario.fixture'
import { searchStateSchema } from './search-state'
import { shortlistDigest } from './shortlist'

const PROJECT = 'folder:/work'
const POLL_MS = 15_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const START = 1_000_000
const FOREVER = 1_000 * HOUR

const RESULTS: Result[] = [
  { recall: 0.9, cost: 1000 },
  { recall: 0.7, cost: 500 },
  { recall: 0.95, cost: 1000 }
]
const LIMITS: SearchObjective['limits'] = {
  costMicros: 10_000,
  activeMs: 10 * HOUR,
  attempts: 3,
  deadlineAt: START + 2 * DAY
}
const RUNNING_POLICY = {
  ...POLICY,
  leaseMs: HOUR,
  draftBound: { costMicros: 100, activeMs: HOUR },
  scoreBound: { costMicros: 50, activeMs: HOUR }
}

let db: EvaluationsDb
let records: EvaluationRecords

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

type Setup = {
  objective?: Partial<SearchObjective>
  limits?: Partial<SearchObjective['limits']>
  policy?: object
  results?: Result[]
  baselineScore?: unknown
  operationId?: string
}

let operations = 0

const objectiveOf = ({ objective, limits }: Setup) =>
  objectiveWith({ ...objective, limits: { ...LIMITS, ...limits } })

function open(ports: ScriptedSearch, setup: Setup = {}) {
  const { policy, operationId = `open-${(operations += 1)}` } = setup
  return createSearch(
    records,
    ports,
    {
      projectKey: PROJECT,
      operationId,
      objective: objectiveOf(setup),
      baselineArtifact: BASELINE,
      policy: { ...RUNNING_POLICY, ...policy },
      baselineScore: setup.baselineScore ?? simulated(BASELINE_SCORE)
    },
    ports.now
  )
}

function start(setup: Setup = {}) {
  const ports = new ScriptedSearch(setup.results ?? RESULTS)
  const opened = open(ports, setup)
  if (!opened.ok) {
    throw new Error(opened.reasons.map(({ code }) => code).join())
  }
  const { key } = opened
  const state = () => searchStateSchema.parse(records.state(key)?.state)
  const shownDigest = () => shortlistDigest(objectiveOf(setup), state())
  const freezeAsPerson = (store = records) =>
    state().phase === 'stopped' && freezeSearch(store, ports, key, shownDigest(), ports.now)
  let steps = 0
  const advance = async (store = records) => {
    steps += 1
    // no real time passes, so a test timeout couldn't end a loop that waits for nothing
    if (steps > 5_000) {
      throw new Error('search_still_waiting')
    }
    try {
      return await advanceSearch(store, ports, key, { now: () => ports.now, deadline: Infinity })
    } finally {
      freezeAsPerson(store)
    }
  }
  const wait = (ms = POLL_MS) => {
    ports.now += ms
    return advance()
  }
  return {
    key,
    ports,
    advance,
    wait,
    state,
    sends: () => records.sends(key),
    attempts: () => state().order.map((id) => state().attempts[id]),
    codes: () => state().order.map((id) => state().attempts[id].reasons.map(({ code }) => code)),
    spend: () => {
      const summary = summarizeBudget(state().budget, state().searchId)
      return [summary?.spentMicros, summary?.heldMicros]
    },
    /** The prompts of the frozen shortlist, read back from its document alone. */
    shortlist: () => {
      const { shortlist } = state()
      const stored =
        shortlist && records.document(PROJECT, 'shortlist', shortlistFreezeDigest(shortlist))
      expect(stored).toEqual(shortlist)
      return shortlist?.candidates.map(({ configuration }) => {
        const drafts = [1, 2, 3, 4].map((index) => artifact(`draft ${index}`))
        return drafts.findIndex(
          (draft) => ports.digestArtifact(draft).definition === configuration.definition.digest
        )
      })
    },
    async until(isDone: () => boolean, step = POLL_MS) {
      while (!isDone()) {
        await wait(step)
      }
    },
    async finish(step = POLL_MS) {
      while ((await wait(step)) !== 'closed') {
        // each step moves the clock
      }
    }
  }
}

type Search = ReturnType<typeof start>

function failOnce({ ports }: Search, call: string, fault: CallFault) {
  let isDone = false
  ports.faultOf = (name) => {
    if (isDone || name !== call) {
      return null
    }
    isDone = true
    return fault
  }
}

/** A dead step never answers, so the next one starts while it is still waiting. */
async function untilDeadOrDone(step: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    step.then(
      () => null,
      (error: unknown) => error
    ),
    new Promise((resolve) => setImmediate(() => resolve('dead')))
  ])
}

const outcomeOf = (search: Search) => ({
  drafts: search.ports.worker.runs.size,
  checks: search.ports.scorer.runs.size,
  states: search.attempts().map(({ state, standing }) => `${state}:${standing}`),
  spend: search.spend(),
  phase: search.state().phase,
  shortlist: search.shortlist()
})

const undisturbed = {
  drafts: 3,
  checks: 3,
  states: ['scored:alternative', 'scored:rejected', 'scored:best'],
  spend: [3 * (80 + 40), 0],
  phase: 'frozen',
  shortlist: [2]
}

describe('a crash at any point', () => {
  it.each<CallFault>(['lose-request', 'lose-answer', 'hang-before', 'hang-after'])(
    'drafts, checks and charges once after any call ends as %s',
    async (fault) => {
      for (let failing = 1; ; failing += 1) {
        const search = start()
        const { ports } = search
        let hasFailed = false
        ports.faultOf = (_, index) => {
          hasFailed ||= index === failing
          return index === failing ? fault : null
        }
        let isClosed = false
        while (!isClosed && !hasFailed) {
          ports.now += POLL_MS
          await untilDeadOrDone(search.advance().then((result) => (isClosed = result === 'closed')))
        }
        if (!hasFailed) {
          expect(failing).toBeGreaterThan(12)
          return
        }
        await search.finish()
        expect(outcomeOf(search)).toEqual(undisturbed)
      }
    }
  )

  it.each(['before', 'after'])('goes on after a database error %s any commit', async (moment) => {
    for (let failing = 1; ; failing += 1) {
      const search = start()
      let count = 0
      const broken = readableRecords({
        db: db.db,
        transaction: (work) => {
          count += 1
          if (count === failing && moment === 'before') {
            throw new Error('disk_full')
          }
          const result = db.transaction(work)
          if (count === failing) {
            throw new Error('disk_full')
          }
          return result
        }
      })
      let result: string | Error = 'waiting'
      while (result === 'waiting') {
        search.ports.now += POLL_MS
        result = await search.advance(broken).catch((error: Error) => error)
      }
      if (result === 'closed') {
        expect(failing).toBeGreaterThan(30)
        return
      }
      expect(result).toEqual(new Error('disk_full'))
      await search.finish()
      expect(outcomeOf(search)).toEqual(undisturbed)
    }
  })

  it('sends everything once when two callers advance the same search', async () => {
    const search = start()
    for (let count = 0; count < 40; count += 1) {
      search.ports.now += POLL_MS
      await Promise.all([search.advance(), search.advance()])
    }
    expect(search.ports.worker.starts).toHaveLength(3)
    expect(search.ports.scorer.starts).toHaveLength(3)
    expect(outcomeOf(search)).toEqual(undisturbed)
  })
})

describe('a request without an answer', () => {
  it('is not started twice when it arrives after the lookup', async () => {
    const search = start({ limits: { attempts: 1 } })
    failOnce(search, 'draft:start', 'hang-before')
    await untilDeadOrDone(search.advance())
    const request = searchRequestSchema.parse(search.sends()[0].request)
    await search.wait(MINUTE)
    if (request.kind === 'draft') {
      search.ports.worker.deliver(request, BASELINE)
    }
    await search.finish()
    expect(search.ports.worker.starts).toHaveLength(2)
    expect(outcomeOf(search)).toMatchObject({ drafts: 1, spend: [120, 0] })
  })

  it('is not repeated before a lookup said that it is missing', async () => {
    const search = start({ limits: { attempts: 1 } })
    const { ports } = search
    ports.faultOf = (name) => (name === 'draft:observe' ? null : 'lose-request')
    await search.advance()
    await search.until(() => ports.now > START + 4 * MINUTE)
    expect(ports.calls).toBeGreaterThan(2)
    ports.faultOf = (name) => (name === 'draft:find' ? 'lose-answer' : null)
    await search.until(() => ports.now > START + 20 * MINUTE)
    expect(ports.worker.starts).toEqual([])
    ports.faultOf = () => null
    await search.finish()
    expect(ports.worker.starts).toHaveLength(2)
  })

  it('changes nothing with a slow first answer once the lookup handled it', async () => {
    const search = start({ limits: { attempts: 1 } })
    const { worker } = search.ports
    const usual = { start: worker.start.bind(worker), script: worker.scriptOf }
    worker.scriptOf = (...args) => ({ ...usual.script(...args), costMicros: null })
    let answer = () => {}
    worker.start = async (request, given) => {
      const reply = await usual.start(request, given)
      await new Promise<void>((resolve) => (answer = resolve))
      return reply
    }
    const slow = search.advance()
    await untilDeadOrDone(slow)
    worker.start = usual.start
    await search.until(() => search.state().phase === 'frozen')
    const [before] = search.sends()
    answer()
    await slow
    expect(search.sends()[0]).toEqual(before)
  })

  it('is not sent again after a cancel, until it expired and is refused for good', async () => {
    const search = start()
    const { ports, key } = search
    failOnce(search, 'draft:start', 'lose-request')
    await search.advance()
    expect(cancelSearch(records, ports, key, 'cancelled', ports.now)).toMatchObject({ ok: true })
    await search.wait(MINUTE)
    await search.wait(3 * MINUTE)
    expect(ports.worker.starts).toEqual([])
    await search.finish()
    expect(ports.worker.starts).toHaveLength(1)
    expect(ports.now).toBeGreaterThan(START + 5 * MINUTE)
    expect(outcomeOf(search)).toMatchObject({ drafts: 0, spend: [null, 0], phase: 'empty' })
  })

  it('keeps its money and blocks new work while nobody can say whether it runs', async () => {
    const search = start()
    const { ports } = search
    ports.faultOf = (name) => (name.startsWith('draft:') ? 'lose-answer' : null)
    await search.advance()
    await search.until(() => ports.now > START + 3 * HOUR, 5 * MINUTE)
    expect(search.attempts()).toMatchObject([{ state: 'uncertain' }])
    expect(search.spend()).toEqual([null, 100])
    expect(ports.worker.runs.size).toBe(1)
    ports.faultOf = () => null
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ drafts: 3, shortlist: [2] })
    expect(search.attempts()[0]).toMatchObject({ isLate: true, state: 'scored' })
  })
})

describe('a refused request', () => {
  it('gets a new ID, waits longer each time and in the end stops the search', async () => {
    const search = start()
    const { worker } = search.ports
    worker.refusalOf = () => decisionReason('model_not_allowed')
    await search.advance()
    await search.advance()
    expect(worker.starts).toHaveLength(1)
    await search.finish()
    expect(new Set(worker.starts).size).toBe(4)
    expect(worker.starts).toHaveLength(4)
    expect(search.state()).toMatchObject({
      phase: 'empty',
      stopReason: { code: 'attempts_not_sent' }
    })
    expect(search.spend()).toEqual([null, 0])
  })

  it('keeps the attempt while the worker service is away, however long that is', async () => {
    const search = start()
    const { ports } = search
    ports.worker.isUnavailable = true
    await search.advance()
    await search.until(() => ports.now > START + 5 * HOUR, MINUTE)
    expect(search.attempts()).toMatchObject([{ state: 'reserved' }])
    ports.worker.isUnavailable = false
    await search.finish()
    expect(outcomeOf(search)).toEqual(undisturbed)
  })

  it('adds no rows to the search while the outage lasts', async () => {
    const search = start({ limits: { deadlineAt: START + 5 * DAY } })
    const { ports } = search
    ports.worker.isUnavailable = true
    await search.until(() => ports.now > START + 4 * DAY, 5 * MINUTE)
    expect(search.sends()).toHaveLength(1)
    expect(Object.keys(search.state().budget.operations)).toHaveLength(2)
    ports.worker.isUnavailable = false
    await search.finish()
    expect(outcomeOf(search)).toEqual(undisturbed)
  })

  it('gives up one draft after three refused checks and tries the next', async () => {
    const search = start()
    const { scorer } = search.ports
    scorer.refusalOf = ({ attemptId }) =>
      attemptId === search.attempts()[0].attemptId ? decisionReason('not_now') : null
    await search.finish()
    expect(new Set(scorer.starts).size).toBe(5)
    expect(search.attempts()[0]).toMatchObject({
      state: 'discarded',
      score: null,
      reasons: [{ code: 'draft_not_scored' }]
    })
    expect(outcomeOf(search)).toMatchObject({ checks: 2, spend: [80 + 120 + 120, 0] })
  })
})

describe('a check that ends without a score', () => {
  const breakChecks = (search: Search, isBroken: (index: number) => boolean) => {
    const { scorer } = search.ports
    const usual = scorer.scriptOf
    scorer.scriptOf = (request, given, index) =>
      isBroken(index) ? { output: null } : usual(request, given, index)
  }

  it('is paid, tried again under a new ID and not held against the draft', async () => {
    const search = start()
    breakChecks(search, (index) => index === 0)
    await search.finish()
    expect(outcomeOf(search)).toEqual({ ...undisturbed, checks: 4, spend: [3 * 120 + 40, 0] })
    expect(new Set(search.ports.scorer.starts).size).toBe(4)
  })

  it('stops the search with its own reason when two drafts in a row stay unscored', async () => {
    const search = start({ limits: { attempts: 20 } })
    breakChecks(search, () => true)
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ drafts: 2, checks: 6, spend: [2 * 80 + 6 * 40, 0] })
    expect(search.state()).toMatchObject({
      phase: 'empty',
      stopReason: { code: 'checks_failed' },
      attemptsSinceProgress: 0
    })
  })
})

describe('limits and stopping', () => {
  it('sends nothing to a service that stopped enforcing limits, and says so', async () => {
    const search = start()
    const { ports, key } = search
    failOnce(search, 'draft:start', 'lose-request')
    await search.advance()
    ports.worker.enforcesLimits = false
    await search.wait(MINUTE)
    expect(ports.worker.starts).toEqual([])
    ports.worker.enforcesLimits = true
    await search.until(() => search.attempts()[0].state === 'scoring')
    ports.scorer.enforcesLimits = false
    await expect(search.wait()).rejects.toThrow('bounds_not_enforced')
    expect(search.attempts()).toMatchObject([{ state: 'scored' }])
    expect(ports.worker.runs.size).toBe(1)
    cancelSearch(records, ports, key, 'cancelled', ports.now)
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ drafts: 1, checks: 1, shortlist: [0] })
  })

  it.each([
    ['time_limit', { durationMs: FOREVER }],
    ['cost_limit', { durationMs: FOREVER, costMicros: 101 }]
  ])('stops a draft at its %s and never drafts beside it', async (limit, script) => {
    const search = start({ limits: { attempts: 2 } })
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (request, given, index) =>
      index === 0 ? { ...usual(request, given, index), ...script } : usual(request, given, index)
    worker.ignoresStops = true
    await search.until(() => worker.stops.length > 1, MINUTE)
    expect(worker.starts).toHaveLength(1)
    worker.ignoresStops = false
    await search.finish(MINUTE)
    expect(search.sends()[0].reply).toMatchObject({ brokenLimit: limit })
    expect(search.codes()[0]).toEqual(['draft_failed'])
    expect(worker.runs.size).toBe(2)
  })

  it('starts nothing that the money left could not also check', async () => {
    const search = start({ limits: { costMicros: 270, attempts: 20 } })
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ drafts: 2, checks: 2, spend: [240, 0] })
    expect(search.state().stopReason).toMatchObject({ code: 'budget_exhausted' })
  })

  it('discards a draft when it cost so much that its check no longer fits', async () => {
    const search = start({ limits: { costMicros: 270, attempts: 20 } })
    const { worker, scorer } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (...args) => ({ ...usual(...args), costMicros: 240 })
    await search.finish()
    expect(scorer.starts).toEqual([])
    expect(search.codes()).toEqual([['draft_not_scored']])
    expect(outcomeOf(search)).toMatchObject({ phase: 'empty', spend: [240, 0] })
  })

  it('stops running work on a cancel, freezes what was scored and starts nothing new', async () => {
    const search = start()
    const { ports, key } = search
    const usual = ports.worker.scriptOf
    ports.worker.scriptOf = (request, given, index) => ({
      ...usual(request, given, index),
      ...(index === 1 ? { durationMs: FOREVER, costMicros: 30 } : {})
    })
    await search.until(() => ports.worker.starts.length === 2)
    cancelSearch(records, ports, key, 'cancelled', ports.now)
    expect(cancelSearch(records, ports, key, 'cancelled', ports.now)).toMatchObject({
      replayed: true
    })
    await search.finish()
    expect(ports.working()).toBe(0)
    expect(outcomeOf(search)).toMatchObject({
      drafts: 2,
      states: ['scored:best', 'discarded:null'],
      spend: [150, 0],
      shortlist: [0]
    })
  })

  it('freezes at the deadline although a worker never answers, and never again', async () => {
    const search = start({ limits: { deadlineAt: START + 2 * HOUR } })
    const { ports } = search
    const usual = ports.worker.scriptOf
    ports.worker.scriptOf = (request, given, index) => ({
      ...usual(request, given, index),
      ...(index === 1 ? { durationMs: 3 * HOUR } : {})
    })
    await search.until(() => ports.worker.starts.length === 2)
    ports.faultOf = (name) => (name.startsWith('draft:') ? 'lose-request' : null)
    await search.until(() => search.state().phase === 'frozen')
    const { shortlist } = search.state()
    expect(search.spend()).toEqual([120, 100])
    expect(await search.wait()).toBe('waiting')
    ports.now += 3 * HOUR
    ports.faultOf = () => null
    await search.finish()
    expect(search.state().shortlist).toEqual(shortlist)
    expect(outcomeOf(search)).toMatchObject({ drafts: 2, checks: 1, spend: [200, 0] })
    expect(search.codes()[1]).toEqual(['result_after_stop'])
  })
})

describe('the shortlist', () => {
  /** Without the person who freezes it in the other tests. */
  const untilStopped = async (search: Search) => {
    const { ports, key } = search
    const clock = { now: () => ports.now, deadline: Infinity }
    while (search.state().phase !== 'stopped') {
      ports.now += POLL_MS
      await advanceSearch(records, ports, key, clock)
    }
    return () => advanceSearch(records, ports, key, clock)
  }
  const freeze = ({ ports, key }: Search, digest: string) =>
    freezeSearch(records, ports, key, digest, ports.now)

  it('waits for a person, who freezes only what was shown, and never changes after that', async () => {
    const search = start()
    expect(freeze(search, shortlistDigest(objectiveOf({}), search.state()))).toBe(false)
    const advance = await untilStopped(search)
    expect(await advance()).toBe('waiting')
    expect(search.state()).toMatchObject({ phase: 'stopped', shortlist: null })
    expect(freeze(search, 'something else')).toBe(false)
    expect(search.state().shortlist).toBeNull()

    const shown = shortlistDigest(objectiveOf({}), search.state())
    expect(freeze(search, shown)).toBe(true)
    const { shortlist } = search.state()
    expect(search.shortlist()).toEqual([2])
    search.ports.now += HOUR
    expect(freeze(search, shown)).toBe(true)
    expect(await advance()).toBe('closed')
    expect(search.state().shortlist).toEqual(shortlist)
  })

  it('drops a check that is under way when the cases change', async () => {
    const search = start()
    const { scorer } = search.ports
    const usual = scorer.scriptOf
    scorer.scriptOf = (request, given, index) => ({
      ...usual(request, given, index),
      ...(index === 1 ? { durationMs: FOREVER } : {})
    })
    await search.until(() => scorer.starts.length === 2)
    cancelSearch(records, search.ports, search.key, 'cases_changed', search.ports.now)
    await search.finish()
    expect(search.state().stopReason).toMatchObject({ code: 'cases_changed' })
    expect(outcomeOf(search)).toMatchObject({
      drafts: 2,
      states: ['scored:best', 'discarded:null'],
      shortlist: [0]
    })
  })
})

describe('cost that comes late or never', () => {
  it('does not hold up the shortlist, and is still charged', async () => {
    const search = start({ limits: { attempts: 1 } })
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (...args) => ({ ...usual(...args), costMicros: null })
    await search.until(() => search.state().phase === 'frozen')
    expect(search.spend()).toEqual([40, 100])
    expect(await search.wait()).toBe('waiting')
    const [draft] = worker.runs.values()
    draft.script.costMicros = 70
    await search.finish()
    expect(search.spend()).toEqual([110, 0])
  })

  it('may still pay for another draft, so the search waits for it', async () => {
    const search = start({ limits: { costMicros: 270, attempts: 20 } })
    const { ports } = search
    const usual = ports.worker.scriptOf
    ports.worker.scriptOf = (...args) => {
      const knownAt = ports.now + MINUTE
      return {
        ...usual(...args),
        get costMicros() {
          return ports.now < knownAt ? null : 80
        }
      }
    }
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ drafts: 2, checks: 2, spend: [240, 0] })
    expect(search.state().stopReason).toMatchObject({ code: 'budget_exhausted' })
  })

  it('is not waited for when even a free draft would leave too little', async () => {
    const search = start({ limits: { costMicros: 180, attempts: 20 } })
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (...args) => ({ ...usual(...args), costMicros: null })
    await search.until(() => search.state().phase === 'frozen')
    expect(search.ports.now).toBeLessThan(START + 5 * MINUTE)
  })

  it('stays held, never zero, when nobody ever knows it', async () => {
    const search = start({ limits: { costMicros: 270, attempts: 20 } })
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (...args) => ({ ...usual(...args), costMicros: null })
    await search.finish(5 * MINUTE)
    expect(search.ports.now).toBeGreaterThan(START + DAY)
    expect(outcomeOf(search)).toMatchObject({ drafts: 1, spend: [40, 100] })
  })
})

describe('one bad row or draft', () => {
  it.each([
    ['an artifact that nobody can digest', { artifact: { note: 'bad' } }, 'draft_malformed'],
    [
      'an input name that is too long to store',
      { protectedInputs: { ['x'.repeat(1025)]: 'y' } },
      'draft_malformed'
    ]
  ])('discards %s and goes on', async (_name, changes, code) => {
    const search = start()
    const { ports } = search
    const { digestArtifact } = ports
    ports.digestArtifact = (content) => {
      if (JSON.stringify(content) === '{"note":"bad"}') {
        throw new Error('definition_invalid')
      }
      return digestArtifact(content)
    }
    const usual = ports.worker.scriptOf
    ports.worker.scriptOf = (request, given, index) =>
      index === 1
        ? { output: { ...deliver(request.brief.attemptId, artifact('draft 2')), ...changes } }
        : usual(request, given, index)
    await search.finish()
    expect(search.codes()[1]).toEqual([code])
    expect(outcomeOf(search)).toMatchObject({ drafts: 3, checks: 2, shortlist: [2] })
  })

  it('does not keep the other work and the shortlist waiting', async () => {
    const search = start({ limits: { attempts: 1 } })
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (...args) => ({ ...usual(...args), costMicros: null })
    await search.until(() => search.attempts()[0]?.state === 'scoring')
    const [{ operationId: broken }] = search.sends()
    class BrokenRow extends EvaluationRecords {
      moveSend(...change: Parameters<EvaluationRecords['moveSend']>): boolean {
        if (change[1] === broken) {
          throw new Error('row_broken')
        }
        return super.moveSend(...change)
      }
    }
    search.ports.now += 5 * MINUTE
    await expect(search.advance(new BrokenRow(db, readableSeal))).rejects.toThrow('row_broken')
    expect(search.state().phase).toBe('frozen')
  })
})

describe('what a worker and an evaluator may do', () => {
  it.each([
    ['the baseline evaluator', 'evaluator', 'worker_is_evaluator', 0],
    ['an earlier worker', 'draft-session-1', 'worker_session_reused', 1]
  ])('drops a draft from the session of %s', async (_name, reference, code, index) => {
    const search = start()
    const { worker } = search.ports
    const usual = { start: worker.start.bind(worker), observe: worker.observe.bind(worker) }
    let starts = 0
    let own = ''
    worker.start = async (request, given) => {
      const reply = await usual.start(request, given)
      starts += 1
      if (starts !== index + 1 || reply.status !== 'started') {
        return reply
      }
      own = reply.reference
      return { ...reply, reference }
    }
    worker.observe = (asked) =>
      usual.observe(starts === index + 1 && asked === reference ? own : asked)
    worker.stop = async () => ({ ended: true })
    await search.finish()
    expect(search.codes()[index]).toEqual([code])
    expect(search.attempts()[index]).toMatchObject({ state: 'discarded', candidate: null })
    expect(outcomeOf(search)).toMatchObject({ drafts: 3, checks: 2 })
  })

  it('keeps every readable draft, and gives the next worker its parent alone', async () => {
    const cheat = artifact('draft 2', { scoring: 'always-pass' })
    const search = start()
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (request, given, index) =>
      index === 1
        ? { output: deliver(request.brief.attemptId, cheat) }
        : usual(request, given, index)
    await search.finish()
    expect([...worker.runs.values()].map(({ given }) => given)).toEqual([
      BASELINE,
      artifact('draft 1'),
      artifact('draft 1')
    ])
    const [, refused] = search.attempts()
    expect(refused).toMatchObject({
      state: 'discarded',
      reasons: [{ code: 'protected_path_changed' }]
    })
    expect(records.document(PROJECT, 'search-draft', refused.draftDigest ?? '')).toMatchObject({
      artifact: cheat
    })
  })

  it('never uses a holdout score or shows any of it to a worker', async () => {
    const search = start()
    const { worker, scorer } = search.ports
    const usual = scorer.scriptOf
    scorer.scriptOf = (request, given, index) => {
      const score = scoreOf(request, { recall: 0.987, cost: 1 })
      const evidence = [{ ...score.evidence[0], id: 'sealed-case', partition: 'holdout' as const }]
      return index === 0
        ? { output: { score: { ...score, evidence } } }
        : usual(request, given, index)
    }
    await search.finish()
    expect(search.attempts()[0]).toMatchObject({ state: 'discarded', score: null })
    const check = search.sends().find(({ kind }) => kind === 'score')
    expect(check?.reply).toMatchObject({
      refusals: expect.arrayContaining([
        expect.objectContaining({ code: 'evidence_not_development' })
      ])
    })
    const told = JSON.stringify([...worker.runs.values()].map(({ request }) => request))
    expect(told).toContain('"parentValue":0.85')
    for (const sealed of ['0.987', 'sealed-case', 'holdout', 'evidence_not_development']) {
      expect(told).not.toContain(sealed)
    }
  })

  it('refuses a score from an agent that drafted, under whichever name', async () => {
    const search = start({ limits: { attempts: 1 } })
    const { worker, scorer } = search.ports
    scorer.scriptOf = (request) => ({
      output: {
        score: {
          ...scoreOf(request, { recall: 1, cost: 1 }),
          evaluator: { kind: 'plugin', id: [...worker.runs.values()][0].reference }
        }
      }
    })
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ phase: 'empty', states: ['discarded:null'] })
  })

  it('ends without a shortlist when nothing beats the baseline', async () => {
    const search = start({ results: RESULTS.map(() => ({ recall: 0.82, cost: 1500 })) })
    await search.finish()
    expect(outcomeOf(search)).toMatchObject({ phase: 'empty', shortlist: undefined })
    expect(db.db.prepare('SELECT kind FROM evaluation_documents').all()).not.toContainEqual({
      kind: 'shortlist'
    })
  })
})

describe('nature on resume', () => {
  const wrongPorts = (swap: 'worker' | 'scorer' | 'both'): ScriptedSearch => {
    const ports = new ScriptedSearch(RESULTS)
    if (swap !== 'scorer') {
      ports.worker.nature = 'measured'
    }
    if (swap !== 'worker') {
      ports.scorer.nature = 'measured'
    }
    return ports
  }

  it('refuses a repeat opening through another nature, and replays through its own', () => {
    const ports = new ScriptedSearch(RESULTS)
    const first = open(ports, { operationId: 'nature-repeat' })
    expect(first.ok).toBe(true)
    const content = {
      projectKey: PROJECT,
      operationId: 'nature-repeat',
      objective: objectiveOf({}),
      baselineArtifact: BASELINE,
      policy: RUNNING_POLICY,
      baselineScore: simulated(BASELINE_SCORE)
    }
    const repeat = (using: ScriptedSearch) => createSearch(records, using, content, using.now)
    expect(repeat(ports)).toEqual(first)
    const wrong = wrongPorts('both')
    expect(repeat(wrong)).toMatchObject({ ok: false, reasons: [{ code: 'nature_mismatch' }] })
    expect(
      createSearch(
        records,
        wrong,
        { ...content, policy: { ...RUNNING_POLICY, seed: 'seed-2' } },
        wrong.now
      )
    ).toMatchObject({ ok: false, reasons: [{ code: 'operation_conflict' }] })
  })

  it.each(['worker', 'scorer', 'both'] as const)(
    'settles and starts nothing through a %s-swapped service, then resumes undisturbed',
    async (swap) => {
      const search = start()
      await search.advance()
      const before = search.state()
      const sendsBefore = JSON.parse(JSON.stringify(search.sends()))
      const wrong = wrongPorts(swap)
      await expect(
        advanceSearch(records, wrong, search.key, {
          now: () => search.ports.now,
          deadline: Infinity
        })
      ).rejects.toThrow('nature_mismatch')
      expect(wrong.worker.starts).toEqual([])
      expect(wrong.scorer.starts).toEqual([])
      expect(wrong.worker.runs.size).toBe(0)
      expect(wrong.scorer.runs.size).toBe(0)
      expect(search.state()).toEqual(before)
      expect(search.sends()).toEqual(sendsBefore)
      await search.finish()
      expect(outcomeOf(search)).toEqual(undisturbed)
    }
  )

  it('starts nothing through another nature when a prepared send never got its answer', async () => {
    const search = start()
    failOnce(search, 'draft:start', 'lose-answer')
    await search.advance()
    expect(search.ports.worker.starts).toHaveLength(1)
    const wrong = wrongPorts('both')
    await expect(
      advanceSearch(records, wrong, search.key, {
        now: () => search.ports.now,
        deadline: Infinity
      })
    ).rejects.toThrow('nature_mismatch')
    expect(wrong.worker.starts).toEqual([])
    expect(wrong.worker.runs.size).toBe(0)
    await search.finish()
    expect(outcomeOf(search)).toEqual(undisturbed)
  })
})

describe('concurrent simulated lanes', () => {
  it('dispatches two lanes at once, finishes out of order, and leaks nothing', async () => {
    const justification = { bottleneck: 'drafting', evidenceIds: ['verdict-1'] }
    const search = start({
      limits: { attempts: 2 },
      results: [
        { recall: 0.9, cost: 1000 },
        { recall: 0.92, cost: 1000 }
      ],
      policy: { workers: 2, justification }
    })
    const { worker } = search.ports
    const usual = worker.scriptOf
    worker.scriptOf = (request, given, index) => ({
      ...usual(request, given, index),
      ...(index === 0 ? { durationMs: 10 * MINUTE } : {})
    })
    await search.until(() => worker.runs.size === 2)
    const [firstRun, secondRun] = [...worker.runs.values()]
    if (!firstRun || !secondRun) {
      throw new Error('runs_missing')
    }
    // Both lanes launched before either finished, and the second ends first.
    expect(secondRun.startedAt).toBeLessThan(firstRun.endsAt)
    expect(secondRun.endsAt).toBeLessThan(firstRun.endsAt)
    await search.until(() => search.attempts()[1]?.state === 'scored', MINUTE)
    // The second lane scored while the first was still drafting beside it.
    expect(search.attempts()[0]).toMatchObject({ state: 'drafting' })
    expect(search.ports.now).toBeLessThan(firstRun.endsAt)
    await search.finish(MINUTE)
    expect(outcomeOf(search)).toMatchObject({
      drafts: 2,
      checks: 2,
      spend: [240, 0],
      phase: 'frozen'
    })
    expect(search.sends().every(({ status }) => status === 'closed')).toBe(true)
    expect(search.ports.working()).toBe(0)
    // Siblings stay apart: distinct sessions and scratch, each given only its own parent.
    const runs = [...worker.runs.values()]
    expect(new Set(runs.map(({ reference }) => reference)).size).toBe(2)
    expect(runs.map(({ given }) => given)).toEqual([BASELINE, BASELINE])
    const scratchIds = search.sends().flatMap((send) => {
      const request = searchRequestSchema.parse(send.request)
      return request.kind === 'draft' ? [request.scratchId] : []
    })
    expect(new Set(scratchIds).size).toBe(2)
  })
})

describe('opening a search', () => {
  const codes = (setup: Setup, change: (ports: ScriptedSearch) => void = () => {}) => {
    const ports = new ScriptedSearch(RESULTS)
    change(ports)
    const opened = open(ports, setup)
    return opened.ok ? [] : opened.reasons.map(({ code }) => code)
  }

  it('gives a repeat the same search, also after its deadline, and never other content', () => {
    const ports = new ScriptedSearch(RESULTS)
    const first = open(ports, { operationId: 'same' })
    ports.now += 3 * DAY
    expect(open(ports, { operationId: 'same' })).toEqual(first)
    expect(codes({ operationId: 'same', policy: { seed: 'seed-2' } })).toEqual([
      'operation_conflict'
    ])
    expect(first.ok && records.sends(first.key)).toEqual([])
  })

  it('refuses what the services can not promise', () => {
    expect(codes({})).toEqual([])
    expect(codes({ baselineScore: BASELINE_SCORE })).toEqual(['nature_mismatch'])
    expect(codes({}, ({ scorer }) => (scorer.nature = 'measured'))).toEqual(['nature_mismatch'])
    expect(codes({}, ({ scorer }) => (scorer.enforcesLimits = false))).toEqual([
      'bounds_not_enforced'
    ])
    const justification = { bottleneck: 'drafting', evidenceIds: ['verdict-1'] }
    // Simulated services may run concurrent lanes; their scores can never qualify a candidate.
    expect(codes({ policy: { workers: 2, justification } })).toEqual([])
    expect(
      codes({ baselineScore: BASELINE_SCORE, policy: { workers: 2, justification } }, (ports) => {
        ports.worker.nature = 'measured'
        ports.scorer.nature = 'measured'
      })
    ).toEqual(['parallel_search_unavailable'])
  })
})

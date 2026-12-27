import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import type { JsonValue } from '../evidence/canonical-digest'
import { configurationDigest, decisionReason } from '../evidence/evidence-records'
import { searchObjectiveDigest, type SearchObjective } from '../evidence/search-objective'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  OPTIMIZER_CONTRACTS,
  optimizerStopOperationId,
  optimizerWorker,
  type OptimizerHosts
} from './optimizer-worker'
import { planDispatch } from './parallel-dispatch'
import type { DraftRequest, SearchPorts } from './search-ports'
import { advanceSearch, cancelSearch, createSearch, freezeSearch } from './search-runner'
import {
  artifact,
  BASELINE,
  BASELINE_SCORE,
  candidateFor,
  digest,
  objectiveWith,
  PARALLEL,
  PROTECTED,
  scoreFor,
  startSearch,
  usage as fixtureUsage,
  type Artifact,
  type Result
} from './search-scenario.fixture'
import { ScriptedSearch, simulated } from './scripted-search.fixture'
import { searchStateSchema, type SearchState } from './search-state'
import { shortlistDigest } from './shortlist'
import { workerBriefSchema } from './worker-brief'

// Deterministic end-to-end lifecycle proof on synthetic disposable fixtures: fake hosts and a
// scripted scorer only. Nature stays `simulated` throughout; nothing here is a measured trial.
const PROJECT = 'folder:/work'
const POLL_MS = 15_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const START = 1_000_000
const LIMITS: SearchObjective['limits'] = {
  costMicros: 10_000,
  activeMs: 10 * HOUR,
  attempts: 4,
  deadlineAt: START + 2 * DAY
}
const RUNNING_POLICY = {
  models: ['model-a'],
  seed: 'seed-1',
  leaseMs: HOUR,
  draftBound: { costMicros: 100, activeMs: HOUR },
  scoreBound: { costMicros: 50, activeMs: HOUR },
  bounds: 'enforced',
  hardLimits: ['costMicros', 'activeMs']
}
const artifactSchema = z.object({
  stages: z.array(z.object({ id: z.string(), prompt: z.string(), gate: z.string() })),
  scoring: z.string()
})
const GOOD: Result = { recall: 0.9, cost: 1000 }
const BETTER: Result = { recall: 0.95, cost: 1100 }
const CHEAPER_REGRESSION: Result = { recall: 0.7, cost: 500 }
const WORSE: Result = { recall: 0.82, cost: 1500 }

const closables: (() => void)[] = []
afterEach(() => {
  while (closables.length > 0) {
    closables.pop()?.()
  }
})

type ChatSpec = {
  artifact: Artifact
  mode?: 'ended' | 'working'
  /** Null is a cost nobody knows yet; a delayed final reading may replace it. */
  costMicros?: number | null
}

type FakeChat = {
  operationId: string
  sessionId: string
  artifact: Artifact
  state: 'working' | 'ended'
  stopped: boolean
  startedAtMs: number
  endedAtMs: number | null
  costMicros: number | null
}

type Durable = {
  chats: Map<string, FakeChat>
  contexts: Map<string, { request: DraftRequest; artifact: JsonValue }>
  requests: Map<string, DraftRequest>
  closed: string[]
  created: number
  startCalls: number
  prompts: string[]
  events: string[]
}

const newDurable = (): Durable => ({
  chats: new Map(),
  contexts: new Map(),
  requests: new Map(),
  closed: [],
  created: 0,
  startCalls: 0,
  prompts: [],
  events: []
})

const iso = (ms: number): string => new Date(ms).toISOString()

/** A fake host whose chats, prompts and contexts are the durable record a restart must reload. */
function fakeHosts(
  durable: Durable,
  specs: readonly ChatSpec[],
  now: () => number,
  loseNextReply: boolean
) {
  let loseReply = loseNextReply
  const bySession = (sessionId: string): FakeChat | undefined =>
    [...durable.chats.values()].find((chat) => chat.sessionId === sessionId)
  const hosts = {
    accessSupport: async () => ({
      isolated: true,
      readOnlyTools: ['Read'],
      filesOutsideWorkspace: 'denied' as const,
      workspaceWrites: 'confined' as const,
      hardCostCap: true,
      reason: null
    }),
    startChat: async (input: { operationId: string; model?: string | null; prompt?: string }) => {
      durable.startCalls += 1
      const known = durable.chats.get(input.operationId)
      if (known) {
        return {
          status: 'started' as const,
          sessionId: known.sessionId,
          agent: 'claude',
          model: input.model ?? null,
          startedAt: iso(known.startedAtMs)
        }
      }
      const spec = specs[Math.min(durable.created, specs.length - 1)]
      durable.created += 1
      const startedAtMs = now()
      const chat: FakeChat = {
        operationId: input.operationId,
        sessionId: `session-${durable.created}`,
        artifact: spec?.artifact ?? BASELINE,
        state: spec?.mode === 'working' ? 'working' : 'ended',
        stopped: false,
        startedAtMs,
        endedAtMs: spec?.mode === 'working' ? null : startedAtMs + 50,
        costMicros: spec?.costMicros === undefined ? 80 : spec.costMicros
      }
      durable.chats.set(input.operationId, chat)
      durable.prompts.push(input.prompt ?? '')
      durable.events.push(`start:${input.operationId}`)
      if (loseReply) {
        loseReply = false
        throw new Error('reply_lost')
      }
      return {
        status: 'started' as const,
        sessionId: chat.sessionId,
        agent: 'claude',
        model: input.model ?? null,
        startedAt: iso(startedAtMs)
      }
    },
    readChat: async ({ sessionId }: { sessionId: string }) => {
      const chat = bySession(sessionId)
      if (!chat) {
        return { found: false as const }
      }
      const endedChat = chat.state === 'ended'
      return {
        found: true as const,
        state: endedChat ? ('ended' as const) : ('working' as const),
        agentEnded: endedChat,
        startedAt: iso(chat.startedAtMs),
        endedAt: chat.endedAtMs === null ? null : iso(chat.endedAtMs),
        model: 'model-a',
        permissionMode: 'ask',
        cost: {
          micros: chat.costMicros,
          currency: 'USD' as const,
          quality: (chat.costMicros === null ? 'unavailable' : 'reported') as
            | 'unavailable'
            | 'reported',
          isComplete: chat.costMicros !== null
        },
        limits: null,
        newestTurn: {
          operationId: chat.operationId,
          finishedAt: chat.endedAtMs === null ? null : iso(chat.endedAtMs),
          model: 'model-a',
          outcome: endedChat ? ('completed' as const) : ('running' as const)
        },
        undelivered: null,
        hasOtherMessages: false
      }
    },
    readReply: async ({ sessionId }: { sessionId: string }) => {
      const chat = bySession(sessionId)
      if (!chat) {
        return { found: false as const, reply: null }
      }
      const reply =
        chat.state === 'ended' && !chat.stopped
          ? {
              operationId: chat.operationId,
              finishedAt: chat.endedAtMs === null ? iso(now()) : iso(chat.endedAtMs),
              model: 'model-a',
              text: JSON.stringify({
                hypothesis: 'A sharper prompt passes the same tests for less.',
                expectedTradeoff: 'Same time, less cost.',
                artifact: chat.artifact
              }),
              isComplete: true,
              outcome: 'completed' as const
            }
          : null
      return { found: true as const, reply }
    },
    stop: async (input: { operationId: string; sessionId: string }) => {
      durable.events.push(`stop:${input.operationId}`)
      const chat = bySession(input.sessionId)
      if (chat && chat.state !== 'ended') {
        chat.state = 'ended'
        chat.stopped = true
        chat.endedAtMs = now()
      }
      return { status: 'stopped' as const }
    },
    receipt: async ({ operationId }: { operationId: string }) => {
      const chat = durable.chats.get(operationId)
      return chat
        ? {
            state: 'started' as const,
            sessionId: chat.sessionId,
            surface: 'chat' as const,
            agent: 'claude',
            startedAt: iso(chat.startedAtMs),
            prompt: 'sent' as const
          }
        : { state: 'missing' as const }
    }
  }
  return { hosts: hosts as unknown as OptimizerHosts }
}

/** The real optimizer worker over the fake durably-backed hosts, labelled simulated for the fixture. */
function syntheticWorker(
  durable: Durable,
  hosts: OptimizerHosts,
  now: () => number
): SearchPorts['worker'] {
  const worker = optimizerWorker({
    hosts,
    contractsOf: () => Object.fromEntries(OPTIMIZER_CONTRACTS.map((name) => [name, 1])),
    projectKey: PROJECT,
    agent: 'claude',
    model: 'model-a',
    enforcesLimits: true,
    approvalDigest: 'approval-1',
    liveApproval: async () => ({
      costMicros: 100,
      activeMs: HOUR,
      digest: 'approval-1',
      projectKey: PROJECT,
      agent: 'claude',
      model: 'model-a'
    }),
    closeScope: async (operationId) => {
      durable.closed.push(operationId)
    },
    now,
    materialize: async (request) => {
      durable.requests.set(request.operationId, request)
      return { hostWorkspaceId: `folder-${request.operationId}` }
    },
    candidateFor: (content, attemptId) =>
      candidateFor(artifactSchema.parse(content), `draft-${attemptId}`),
    protectedInputsOf: () => PROTECTED,
    contextOf: async (reference) => durable.contexts.get(reference) ?? null,
    noteSession: async (operationId, reference) => {
      const request = durable.requests.get(operationId)
      if (request) {
        durable.contexts.set(reference, { request, artifact: BASELINE })
      }
    }
  })
  return { ...worker, nature: 'simulated' }
}

function syntheticScorer(
  scripted: ScriptedSearch,
  results: ReadonlyMap<string, Result>,
  artifacts: readonly Artifact[]
): void {
  scripted.scorer.nature = 'simulated'
  const promptOf = new Map(
    artifacts.map((item) => [scripted.digestArtifact(item).definition, item.stages[0].prompt])
  )
  scripted.scorer.scriptOf = (request) => ({
    costMicros: 40,
    output: {
      score: JSON.parse(
        JSON.stringify(
          simulated(
            scoreFor(
              request.attemptId,
              configurationDigest(request.candidate.configuration),
              results.get(promptOf.get(request.candidate.configuration.definition.digest) ?? '') ??
                GOOD
            )
          )
        )
      ) as JsonValue
    }
  })
}

type RunOptions = {
  specs: readonly ChatSpec[]
  artifacts: readonly Artifact[]
  results?: ReadonlyMap<string, Result>
  objective?: SearchObjective
  policy?: object
  operationId?: string
  loseNextReply?: boolean
  directory?: string
}

function openRun(opts: RunOptions) {
  let db = new EvaluationsDb(opts.directory ?? null)
  closables.push(() => db.close())
  let records = readableRecords(db)
  const reopen = () => {
    db.close()
    db = new EvaluationsDb(opts.directory ?? null)
    records = readableRecords(db)
    return records
  }
  const scripted = new ScriptedSearch([GOOD])
  const durable = newDurable()
  const fake = fakeHosts(durable, opts.specs, () => scripted.now, opts.loseNextReply ?? false)
  const ports: SearchPorts = {
    worker: syntheticWorker(durable, fake.hosts, () => scripted.now),
    scorer: scripted.scorer,
    digestArtifact: scripted.digestArtifact
  }
  syntheticScorer(scripted, opts.results ?? new Map(), opts.artifacts)
  const objective = opts.objective ?? objectiveWith({ limits: LIMITS })
  const opened = createSearch(
    records,
    ports,
    {
      projectKey: PROJECT,
      operationId: opts.operationId ?? 'lifecycle-1',
      objective,
      baselineArtifact: BASELINE,
      policy: { ...RUNNING_POLICY, ...opts.policy },
      baselineScore: simulated(BASELINE_SCORE)
    },
    scripted.now
  )
  if (!opened.ok) {
    throw new Error(opened.reasons.map(({ code }) => code).join())
  }
  const { key } = opened
  const state = (): SearchState => searchStateSchema.parse(records.state(key)?.state)
  let steps = 0
  const advance = async (using: SearchPorts = ports): Promise<string> => {
    steps += 1
    if (steps > 5_000) {
      throw new Error('search_still_waiting')
    }
    try {
      return await advanceSearch(records, using, key, {
        now: () => scripted.now,
        deadline: Infinity
      })
    } finally {
      if (state().phase === 'stopped') {
        freezeSearch(records, using, key, shortlistDigest(objective, state()), scripted.now)
      }
    }
  }
  const wait = async (ms = POLL_MS, using?: SearchPorts): Promise<string> => {
    scripted.now += ms
    return advance(using)
  }
  const finish = async (using?: SearchPorts): Promise<void> => {
    while ((await wait(POLL_MS, using)) !== 'closed') {}
  }
  const until = async (done: () => boolean, using?: SearchPorts): Promise<void> => {
    while (!done()) {
      await wait(POLL_MS, using)
    }
  }
  const attemptsOf = () => state().order.map((id) => state().attempts[id])
  const spend = (): [number | null, number | null] => {
    const summary = summarizeBudget(state().budget, state().searchId)
    return [summary?.spentMicros ?? null, summary?.heldMicros ?? null]
  }
  const shortlistPrompts = (artifacts: readonly Artifact[]) =>
    state().shortlist?.candidates.map(({ configuration }) =>
      artifacts.findIndex(
        (item) => scripted.digestArtifact(item).definition === configuration.definition.digest
      )
    )
  return {
    records,
    scripted,
    durable,
    ports,
    key,
    objective,
    state,
    advance,
    wait,
    finish,
    until,
    attemptsOf,
    spend,
    shortlistPrompts,
    reopen
  }
}

const standingsOf = (run: ReturnType<typeof openRun>): string[] =>
  run.attemptsOf().map((attempt) => `${attempt.state}:${attempt.standing}`)

const codesOf = (run: ReturnType<typeof openRun>): string[][] =>
  run.attemptsOf().map((attempt) => attempt.reasons.map(({ code }) => code))

it('shortlists only the valid improvement among a cheaper regression, a duplicate and a protected draft', async () => {
  const better = artifact('draft better')
  const cheap = artifact('draft cheap')
  const cheat = artifact('draft cheat', { scoring: 'changed' })
  const artifacts = [better, cheap, cheat]
  const run = openRun({
    specs: [{ artifact: better }, { artifact: cheap }, { artifact: better }, { artifact: cheat }],
    artifacts,
    results: new Map([
      ['draft better', BETTER],
      ['draft cheap', CHEAPER_REGRESSION]
    ])
  })
  await run.finish()
  expect(standingsOf(run)).toEqual([
    'scored:best',
    'scored:rejected',
    'discarded:null',
    'discarded:null'
  ])
  expect(codesOf(run)[1]).toEqual(['limit_failed'])
  expect(codesOf(run)[2]).toContain('duplicate_candidate')
  expect(codesOf(run)[3]).toContain('protected_path_changed')
  // Duplicate and protected drafts are refused before any scoring spend.
  expect(run.scripted.scorer.starts).toHaveLength(2)
  expect(run.spend()).toEqual([4 * 80 + 2 * 40, 0])
  expect(run.state().phase).toBe('frozen')
  expect(run.shortlistPrompts(artifacts)).toEqual([0])
  // The active setup is untouched: baseline score and objective digest stand as opened.
  expect(run.state().baselineScore).toEqual(simulated(BASELINE_SCORE))
  expect(run.state().objectiveDigest).toBe(searchObjectiveDigest(run.objective))
})

it('gives the optimizer identical input and history when only the holdout-bearing dataset revision changes', async () => {
  const better = artifact('draft better')
  const cheap = artifact('draft cheap')
  const artifacts = [better, cheap]
  const limits: SearchObjective['limits'] = { ...LIMITS, attempts: 2 }
  const runWith = async (dataset: SearchObjective['dataset']) => {
    const run = openRun({
      specs: [{ artifact: better }, { artifact: cheap }],
      artifacts,
      results: new Map([
        ['draft better', BETTER],
        ['draft cheap', CHEAPER_REGRESSION]
      ]),
      objective: objectiveWith({ limits, dataset }),
      operationId: 'lifecycle-holdout'
    })
    await run.finish()
    return run
  }
  const first = await runWith({ id: 'dataset', revision: 1, digest: digest('c') })
  const resealed = await runWith({ id: 'dataset', revision: 2, digest: digest('7') })
  expect(resealed.durable.prompts).toEqual(first.durable.prompts)
  expect(first.durable.prompts.length).toBeGreaterThan(0)
  expect(standingsOf(resealed)).toEqual(standingsOf(first))
  expect(codesOf(resealed)).toEqual(codesOf(first))
  expect(resealed.spend()).toEqual(first.spend())
  expect(resealed.shortlistPrompts(artifacts)).toEqual(first.shortlistPrompts(artifacts))
})

it('discards a draft whose checks are refused, charges no scoring for the refusals, and shortlists the next', async () => {
  const one = artifact('draft one')
  const two = artifact('draft two')
  const artifacts = [one, two]
  const run = openRun({
    specs: [{ artifact: one }, { artifact: two }],
    artifacts,
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 2 } })
  })
  let refusals = 0
  run.scripted.scorer.refusalOf = () => {
    refusals += 1
    return refusals <= 3 ? decisionReason('not_now') : null
  }
  await run.finish()
  expect(run.scripted.scorer.starts).toHaveLength(4)
  expect(new Set(run.scripted.scorer.starts).size).toBe(4)
  expect(run.attemptsOf()[0]).toMatchObject({ state: 'discarded', score: null })
  expect(codesOf(run)[0]).toEqual(['draft_not_scored'])
  expect(standingsOf(run)[1]).toBe('scored:best')
  expect(run.spend()).toEqual([2 * 80 + 40, 0])
  expect(run.shortlistPrompts(artifacts)).toEqual([1])
})

it('stops the running optimizer draft on cancel, closes its folder, and starts nothing new', async () => {
  const one = artifact('draft one')
  const two = artifact('draft two')
  const artifacts = [one, two]
  const run = openRun({
    specs: [{ artifact: one }, { artifact: two, mode: 'working' }],
    artifacts,
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 3 } })
  })
  await run.until(() => run.durable.created === 2)
  const secondOperationId = [...run.durable.requests.keys()][1]
  if (!secondOperationId) {
    throw new Error('second_operation_missing')
  }
  cancelSearch(run.records, run.ports, run.key, 'cancelled', run.scripted.now)
  await run.finish()
  expect(run.durable.created).toBe(2)
  expect(run.durable.events).toContain(`stop:${optimizerStopOperationId(secondOperationId)}`)
  expect(run.durable.closed).toContain(secondOperationId)
  expect(codesOf(run)[1]).toContain('draft_cancelled')
  expect(run.spend()).toEqual([80 + 40 + 80, 0])
  expect(run.state().phase).toBe('frozen')
  expect(run.shortlistPrompts(artifacts)).toEqual([0])
})

it('stops a draft that outlives its time bound before drafting beside it', async () => {
  const one = artifact('draft one')
  const two = artifact('draft two')
  const artifacts = [one, two]
  const run = openRun({
    specs: [{ artifact: one, mode: 'working' }, { artifact: two }],
    artifacts,
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 2 } }),
    policy: { draftBound: { costMicros: 100, activeMs: 60_000 } }
  })
  await run.finish()
  const [firstOperationId, secondOperationId] = [...run.durable.requests.keys()]
  if (!firstOperationId || !secondOperationId) {
    throw new Error('operations_missing')
  }
  const stopAt = run.durable.events.indexOf(`stop:${optimizerStopOperationId(firstOperationId)}`)
  const secondStartAt = run.durable.events.indexOf(`start:${secondOperationId}`)
  expect(stopAt).toBeGreaterThan(-1)
  expect(secondStartAt).toBeGreaterThan(stopAt)
  expect(codesOf(run)[0]).toEqual(['draft_failed'])
  expect(standingsOf(run)[1]).toBe('scored:best')
  expect(run.spend()).toEqual([80 + 80 + 40, 0])
  expect(run.shortlistPrompts(artifacts)).toEqual([1])
})

it('stops at the plateau when optimizer drafts stop improving', async () => {
  const drafts = [1, 2, 3, 4, 5].map((index) => artifact(`draft plateau ${index}`))
  const run = openRun({
    specs: drafts.map((item) => ({ artifact: item })),
    artifacts: drafts,
    results: new Map(drafts.map((item) => [item.stages[0].prompt, WORSE])),
    objective: objectiveWith({
      limits: { ...LIMITS, attempts: 5 },
      stopAfterAttemptsWithoutProgress: 2
    })
  })
  await run.finish()
  expect(run.durable.created).toBe(2)
  expect(run.state().stopReason).toMatchObject({ code: 'no_progress' })
  expect(run.state().phase).toBe('empty')
  expect(run.state().shortlist).toBeNull()
  expect(run.spend()).toEqual([2 * (80 + 40), 0])
})

it('exhausts the shared allowance and starts no check it cannot pay for', async () => {
  const drafts = [artifact('draft one'), artifact('draft two'), artifact('draft three')]
  const run = openRun({
    specs: drafts.map((item) => ({ artifact: item })),
    artifacts: drafts,
    results: new Map(drafts.map((item) => [item.stages[0].prompt, GOOD])),
    objective: objectiveWith({
      limits: { ...LIMITS, costMicros: 270, attempts: 20 }
    })
  })
  await run.finish()
  expect(run.durable.created).toBe(2)
  expect(run.scripted.scorer.starts).toHaveLength(2)
  expect(run.spend()).toEqual([240, 0])
  expect(run.state().stopReason).toMatchObject({ code: 'budget_exhausted' })
  expect(run.state().phase).toBe('frozen')
})

it('charges a delayed final draft cost once, after the shortlist froze', async () => {
  const valid = artifact('draft valid')
  const run = openRun({
    specs: [{ artifact: valid, costMicros: null }],
    artifacts: [valid],
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 1 } })
  })
  await run.until(() => run.state().phase === 'frozen')
  // The scorer is paid; the draft bound stays held while its final cost is unknown.
  expect(run.spend()).toEqual([40, 100])
  const [chat] = [...run.durable.chats.values()]
  if (!chat) {
    throw new Error('chat_missing')
  }
  chat.costMicros = 70
  await run.finish()
  expect(run.spend()).toEqual([110, 0])
  await run.advance()
  expect(run.spend()).toEqual([110, 0])
  expect(run.shortlistPrompts([valid])).toEqual([0])
})

it('finds a chat whose start acknowledgement was lost after an adapter rebuild over saved host receipts, without starting another', async () => {
  const valid = artifact('draft valid')
  const run = openRun({
    specs: [{ artifact: valid }],
    artifacts: [valid],
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 1 } }),
    loseNextReply: true
  })
  await run.advance()
  expect(run.durable.created).toBe(1)
  expect(run.durable.chats.size).toBe(1)
  // An adapter rebuild: only JSON-surviving host chats, contexts and requests cross over.
  // SAFETY: the serialized durable record is the value this test itself just wrote as JSON.
  const raw = JSON.parse(
    JSON.stringify({
      chats: [...run.durable.chats],
      contexts: [...run.durable.contexts],
      requests: [...run.durable.requests],
      closed: run.durable.closed,
      created: run.durable.created,
      startCalls: run.durable.startCalls,
      prompts: run.durable.prompts,
      events: run.durable.events
    })
  ) as {
    chats: [string, FakeChat][]
    contexts: [string, { request: DraftRequest; artifact: JsonValue }][]
    requests: [string, DraftRequest][]
    closed: string[]
    created: number
    startCalls: number
    prompts: string[]
    events: string[]
  }
  const revived: Durable = {
    chats: new Map(raw.chats),
    contexts: new Map(raw.contexts),
    requests: new Map(raw.requests),
    closed: raw.closed,
    created: raw.created,
    startCalls: raw.startCalls,
    prompts: raw.prompts,
    events: raw.events
  }
  const fake = fakeHosts(revived, [{ artifact: valid }], () => run.scripted.now, false)
  const ports: SearchPorts = {
    worker: syntheticWorker(revived, fake.hosts, () => run.scripted.now),
    scorer: run.scripted.scorer,
    digestArtifact: run.scripted.digestArtifact
  }
  await run.finish(ports)
  expect(revived.created).toBe(1)
  expect(revived.startCalls).toBe(1)
  expect(revived.chats.size).toBe(1)
  expect(run.durable.created).toBe(1)
  expect(run.spend()).toEqual([120, 0])
  expect(run.shortlistPrompts([valid])).toEqual([0])
})

const spendOf = (state: SearchState): [number | null, number | null] => {
  const summary = summarizeBudget(state.budget, state.searchId)
  return [summary?.spentMicros ?? null, summary?.heldMicros ?? null]
}

const shortlisted = (state: SearchState, prompt: string): boolean =>
  (state.shortlist?.candidates ?? [])
    .map(({ configuration }) => configurationDigest(configuration))
    .includes(configurationDigest(candidateFor(artifact(prompt)).configuration))

it('counts a delayed final bill once under the shared allowance of two simultaneous lanes', () => {
  const objective = objectiveWith({
    limits: { ...objectiveWith().limits, costMicros: 310 }
  })
  const search = startSearch(objective, PARALLEL)
  const [first, second] = search.plan()
  if (!first || !second) {
    throw new Error('lanes_missing')
  }
  search.dispatch(first)
  search.dispatch(second)
  search.draft(first, artifact('lane one'), null)
  search.startScoring(first)
  search.score(first, BETTER)
  search.draft(second, artifact('lane two'))
  search.startScoring(second)
  // Strictly dominated by lane one on recall and cost, so it cannot shortlist.
  search.score(second, { recall: 0.9, cost: 1200 })
  // Lane one's draft cost is unknown: its bound stays held against the one allowance.
  expect(spendOf(search.state)).toEqual([160, 100])
  expect(planDispatch(objective, search.state, 5)).toEqual([])
  // The delayed final bill arrives twice, and is charged once.
  const bill = {
    type: 'record-usage',
    operationId: `${first}:draft:0`,
    usage: fixtureUsage(70),
    now: 6
  } as const
  search.send(bill)
  search.send(bill)
  expect(spendOf(search.state)).toEqual([230, 0])
  expect(search.try({ type: 'check-stop', now: 7 })).toEqual(['budget_exhausted'])
  // A stored-state restart replays the same bill to the same total.
  search.state = searchStateSchema.parse(JSON.parse(JSON.stringify(search.state)))
  search.send(bill)
  expect(spendOf(search.state)).toEqual([230, 0])
  search.freeze()
  expect(shortlisted(search.state, 'lane one')).toBe(true)
  expect(shortlisted(search.state, 'lane two')).toBe(false)
})

it('resumes two in-flight lanes after the durable store is closed and reopened, with a rebuilt worker', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'optimizer-restart-'))
  closables.push(() => rmSync(directory, { recursive: true, force: true }))
  const laneOne = artifact('lane one')
  const laneTwo = artifact('lane two')
  const artifacts = [laneOne, laneTwo]
  const run = openRun({
    specs: [
      { artifact: laneOne, mode: 'working', costMicros: null },
      { artifact: laneTwo, mode: 'working' }
    ],
    artifacts,
    results: new Map([
      ['lane one', BETTER],
      ['lane two', { recall: 0.9, cost: 1200 }]
    ]),
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 2, costMicros: 310 } }),
    policy: { workers: 2, justification: { bottleneck: 'drafting', evidenceIds: ['verdict-1'] } },
    directory
  })
  await run.until(() => run.durable.created === 2)
  // Both lanes hold a persisted reservation and are in flight at once.
  expect(run.attemptsOf().map(({ state }) => state)).toEqual(['drafting', 'drafting'])
  expect(
    Object.values(run.state().budget.operations).filter(({ state }) => state === 'dispatched')
  ).toHaveLength(2)
  const records = run.reopen()
  // Rebuilt adapter over host-side chats; the search store is a fresh open of the same file.
  const fake = fakeHosts(
    run.durable,
    [{ artifact: laneOne }, { artifact: laneTwo }],
    () => run.scripted.now,
    false
  )
  const ports: SearchPorts = {
    worker: syntheticWorker(run.durable, fake.hosts, () => run.scripted.now),
    scorer: run.scripted.scorer,
    digestArtifact: run.scripted.digestArtifact
  }
  const [firstChat, secondChat] = [...run.durable.chats.values()]
  if (!firstChat || !secondChat) {
    throw new Error('chats_missing')
  }
  // Lane two finishes first, after the restart, while lane one is still drafting.
  secondChat.state = 'ended'
  secondChat.endedAtMs = secondChat.startedAtMs + 50
  await run.until(() => run.attemptsOf()[1]?.state === 'scored', ports)
  expect(run.attemptsOf()[0]).toMatchObject({ state: 'drafting' })
  // Lane one ends with its cost still unknown; its bound stays held under the shared allowance.
  firstChat.state = 'ended'
  firstChat.endedAtMs = firstChat.startedAtMs + 50
  await run.until(() => run.attemptsOf()[0]?.state === 'scored', ports)
  expect(run.spend()).toEqual([160, 100])
  // The delayed final charge lands once.
  firstChat.costMicros = 70
  await run.finish(ports)
  expect(run.spend()).toEqual([230, 0])
  await run.advance(ports)
  expect(run.spend()).toEqual([230, 0])
  // Nothing was duplicated or leaked across the restart.
  expect(run.durable.created).toBe(2)
  expect(run.durable.startCalls).toBe(2)
  expect(records.sends(run.key).every(({ status }) => status === 'closed')).toBe(true)
  expect(run.shortlistPrompts(artifacts)).toEqual([0])
  // Siblings stayed apart: own scratch, own parent, no outcomes from the other lane in either brief.
  const briefOf = (prompt: string) =>
    workerBriefSchema.parse(
      JSON.parse(prompt.slice(prompt.indexOf('BRIEF\n') + 6, prompt.indexOf('\n\nPARENT ARTIFACT')))
    )
  const briefs = run.durable.prompts.map(briefOf)
  expect(briefs[0]?.parentDigest).toBe(briefs[1]?.parentDigest)
  expect(briefs.map(({ earlierOutcomes }) => earlierOutcomes)).toEqual([[], []])
  expect(briefs[0]?.attemptId).not.toBe(briefs[1]?.attemptId)
  const scratchIds = [...run.durable.requests.values()].map(({ scratchId }) => scratchId)
  expect(new Set(scratchIds).size).toBe(2)
})

it('rejects wrong-nature ports after close/reopen without external calls, then resumes with the original nature', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'optimizer-nature-'))
  closables.push(() => rmSync(directory, { recursive: true, force: true }))
  const valid = artifact('draft valid')
  const run = openRun({
    specs: [{ artifact: valid, mode: 'working' }],
    artifacts: [valid],
    objective: objectiveWith({ limits: { ...LIMITS, attempts: 1 } }),
    directory
  })
  await run.until(() => run.durable.created === 1)
  expect(run.attemptsOf()[0]).toMatchObject({ state: 'drafting' })
  const heldBefore = run.spend()
  run.reopen()
  const rebuiltWorker = () =>
    syntheticWorker(
      run.durable,
      fakeHosts(run.durable, [{ artifact: valid }], () => run.scripted.now, false).hosts,
      () => run.scripted.now
    )
  const wrongWorkerPorts: SearchPorts = {
    worker: { ...rebuiltWorker(), nature: 'measured' },
    scorer: run.scripted.scorer,
    digestArtifact: run.scripted.digestArtifact
  }
  const wrongScorer = new ScriptedSearch([GOOD])
  wrongScorer.scorer.nature = 'measured'
  const wrongScorerPorts: SearchPorts = {
    worker: rebuiltWorker(),
    scorer: wrongScorer.scorer,
    digestArtifact: run.scripted.digestArtifact
  }
  await expect(run.advance(wrongWorkerPorts)).rejects.toThrow('nature_mismatch')
  await expect(run.advance(wrongScorerPorts)).rejects.toThrow('nature_mismatch')
  // No external work happened: no new chat, no scorer start, held funds untouched.
  expect(run.durable.created).toBe(1)
  expect(run.durable.startCalls).toBe(1)
  expect(wrongScorer.scorer.starts).toEqual([])
  expect(run.spend()).toEqual(heldBefore)
  expect(run.attemptsOf()[0]).toMatchObject({ state: 'drafting' })
  // The original nature resumes the persisted send and freezes the spend.
  const fake = fakeHosts(run.durable, [{ artifact: valid }], () => run.scripted.now, false)
  const ports: SearchPorts = {
    worker: syntheticWorker(run.durable, fake.hosts, () => run.scripted.now),
    scorer: run.scripted.scorer,
    digestArtifact: run.scripted.digestArtifact
  }
  const [chat] = [...run.durable.chats.values()]
  if (!chat) {
    throw new Error('chat_missing')
  }
  chat.state = 'ended'
  chat.endedAtMs = chat.startedAtMs + 50
  await run.finish(ports)
  expect(run.durable.created).toBe(1)
  expect(run.spend()).toEqual([120, 0])
  expect(run.shortlistPrompts([valid])).toEqual([0])
})

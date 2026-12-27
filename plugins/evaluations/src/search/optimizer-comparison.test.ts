import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { configurationDigest } from '../evidence/evidence-records'
import { shortlistFreezeDigest, type SearchObjective } from '../evidence/search-objective'
import type { JsonValue } from '../evidence/canonical-digest'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { OPTIMIZER_CONTRACTS, optimizerWorker, type OptimizerHosts } from './optimizer-worker'
import type { DraftRequest, SearchPorts } from './search-ports'
import { advanceSearch, createSearch, freezeSearch } from './search-runner'
import {
  artifact,
  BASELINE,
  BASELINE_SCORE,
  candidateFor,
  objectiveWith,
  POLICY,
  PROTECTED,
  scoreFor,
  type Artifact,
  type Result
} from './search-scenario.fixture'
import { ScriptedSearch, simulated } from './scripted-search.fixture'
import type { DevelopmentScore } from './search-score'
import { searchStateSchema, type SearchState } from './search-state'
import { shortlistDigest } from './shortlist'

const PROJECT = 'folder:/work'
const POLL_MS = 15_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const START = 1_000_000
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
const artifactSchema = z.object({
  stages: z.array(z.object({ id: z.string(), prompt: z.string(), gate: z.string() })),
  scoring: z.string()
})
const GOOD: Result = { recall: 0.9, cost: 1000 }

let db: EvaluationsDb
let records: ReturnType<typeof readableRecords>

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

/** An unbilled provider: every chat ends at once with the next scripted reply in sequence. */
function fakeSessions(replies: readonly Artifact[], now: () => number) {
  const contexts = new Map<string, { request: DraftRequest; artifact: JsonValue }>()
  const requests = new Map<string, DraftRequest>()
  const replyOfSession = new Map<string, Artifact>()
  let started = 0
  const hosts = {
    accessSupport: async () => ({
      isolated: true,
      readOnlyTools: ['Read'],
      filesOutsideWorkspace: 'denied' as const,
      workspaceWrites: 'confined' as const,
      hardCostCap: true,
      reason: null
    }),
    startChat: async (input: { operationId: string; model?: string | null }) => {
      const sessionId = `session-${input.operationId}`
      if (!replyOfSession.has(sessionId)) {
        replyOfSession.set(sessionId, replies[Math.min(started, replies.length - 1)])
        started += 1
      }
      return {
        status: 'started' as const,
        sessionId,
        agent: 'claude',
        model: input.model ?? null,
        startedAt: new Date(now()).toISOString()
      }
    },
    readChat: async ({ sessionId }: { sessionId: string }) => ({
      found: true as const,
      state: 'ended' as const,
      agentEnded: true,
      startedAt: new Date(now()).toISOString(),
      endedAt: new Date(now() + 50).toISOString(),
      model: 'model-a',
      permissionMode: 'ask',
      cost: {
        micros: 80,
        currency: 'USD' as const,
        quality: 'reported' as const,
        isComplete: true
      },
      limits: null,
      newestTurn: {
        operationId: sessionId.slice('session-'.length),
        finishedAt: new Date(now() + 50).toISOString(),
        model: 'model-a',
        outcome: 'completed' as const
      },
      undelivered: null,
      hasOtherMessages: false
    }),
    readReply: async ({ sessionId }: { sessionId: string }) => ({
      found: true as const,
      reply: {
        operationId: sessionId.slice('session-'.length),
        finishedAt: new Date(now() + 50).toISOString(),
        model: 'model-a',
        text: JSON.stringify({
          hypothesis: 'A sharper prompt passes the same tests for less.',
          expectedTradeoff: 'Same time, less cost.',
          artifact: replyOfSession.get(sessionId) ?? replies.at(-1)
        }),
        isComplete: true,
        outcome: 'completed' as const
      }
    }),
    stop: async () => ({ status: 'stopped' as const }),
    receipt: async () => ({ state: 'missing' as const })
  }
  return { hosts: hosts as unknown as OptimizerHosts, contexts, requests }
}

let operations = 0

async function runSearch(
  ports: SearchPorts,
  world: { now: number },
  baselineScore: DevelopmentScore,
  artifacts: readonly Artifact[],
  limits: SearchObjective['limits'] = LIMITS
) {
  const now = world
  const objective = objectiveWith({ limits })
  const opened = createSearch(
    records,
    ports,
    {
      projectKey: PROJECT,
      operationId: `compare-${(operations += 1)}`,
      objective,
      baselineArtifact: BASELINE,
      policy: RUNNING_POLICY,
      baselineScore
    },
    now.now
  )
  if (!opened.ok) {
    throw new Error(opened.reasons.map(({ code }) => code).join())
  }
  const { key } = opened
  const state = (): SearchState => searchStateSchema.parse(records.state(key)?.state)
  const freezeAsPerson = (): void => {
    if (state().phase === 'stopped') {
      freezeSearch(records, ports, key, shortlistDigest(objective, state()), now.now)
    }
  }
  let steps = 0
  const advance = async (): Promise<string> => {
    steps += 1
    if (steps > 5_000) {
      throw new Error('search_still_waiting')
    }
    try {
      return await advanceSearch(records, ports, key, {
        now: () => now.now,
        deadline: Infinity
      })
    } finally {
      freezeAsPerson()
    }
  }
  while ((await advance()) !== 'closed') {
    now.now += POLL_MS
  }
  const final = state()
  const shortlist = final.shortlist
  const stored = shortlist
    ? records.document(PROJECT, 'shortlist', shortlistFreezeDigest(shortlist))
    : null
  if (shortlist) {
    expect(stored).toEqual(shortlist)
  }
  const summary = summarizeBudget(final.budget, final.searchId)
  return {
    state: final,
    standings: Object.values(final.attempts).map(
      (attempt) => `${attempt.state}:${attempt.standing}`
    ),
    codes: Object.values(final.attempts).flatMap((attempt) =>
      attempt.reasons.map(({ code }) => code)
    ),
    natures: Object.values(final.attempts).flatMap((attempt) =>
      attempt.score ? [attempt.score.nature] : []
    ),
    spend: summary?.spentMicros ?? null,
    shortlistPrompts: shortlist?.candidates.map(({ configuration }) =>
      artifacts.findIndex(
        (candidate) =>
          ports.digestArtifact(candidate).definition === configuration.definition.digest
      )
    )
  }
}

function optimizerPorts(
  scripted: ScriptedSearch,
  reply: Artifact | readonly Artifact[],
  result: Result
): SearchPorts {
  scripted.scorer.nature = 'measured'
  scripted.scorer.scriptOf = (request) => ({
    costMicros: 40,
    output: {
      score: JSON.parse(
        JSON.stringify(
          scoreFor(request.attemptId, configurationDigest(request.candidate.configuration), result)
        )
      ) as JsonValue
    }
  })
  const fake = fakeSessions(Array.isArray(reply) ? reply : [reply], () => scripted.now)
  const worker = optimizerWorker({
    hosts: fake.hosts,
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
    closeScope: async () => {},
    now: () => scripted.now,
    materialize: async (request) => {
      fake.requests.set(request.operationId, request)
      return { hostWorkspaceId: 'folder-1' }
    },
    candidateFor: (content, attemptId) =>
      candidateFor(artifactSchema.parse(content), `draft-${attemptId}`),
    protectedInputsOf: () => PROTECTED,
    contextOf: async (reference) => fake.contexts.get(reference) ?? null,
    noteSession: async (operationId, reference) => {
      const request = fake.requests.get(operationId)
      if (request) {
        fake.contexts.set(reference, { request, artifact: BASELINE })
      }
    }
  })
  return {
    worker,
    scorer: scripted.scorer,
    digestArtifact: scripted.digestArtifact
  }
}

it('reports a neutral result when plain drafting and the optimizer propose the same draft', async () => {
  // Three attempts, no target: both arms draft and score the same three artifacts at the
  // same per-draft and per-score costs, so standings, spend and shortlist must match exactly.
  const artifacts = [artifact('draft 1'), artifact('draft 2'), artifact('draft 3')]
  const manualPorts = new ScriptedSearch([GOOD, GOOD, GOOD])
  const manual = await runSearch(manualPorts, manualPorts, simulated(BASELINE_SCORE), artifacts)
  const scripted = new ScriptedSearch([GOOD, GOOD, GOOD])
  const optimizer = await runSearch(
    optimizerPorts(scripted, artifacts, GOOD),
    scripted,
    BASELINE_SCORE,
    artifacts
  )
  expect(optimizer.shortlistPrompts).toEqual(manual.shortlistPrompts)
  expect(optimizer.shortlistPrompts).toEqual([0, 1, 2])
  expect(optimizer.standings).toEqual(manual.standings)
  expect(optimizer.spend).toBe(manual.spend)
  // Provenance stays labelled: the scripted lane never reports measured, and vice versa.
  expect(manual.natures).toEqual(['simulated', 'simulated', 'simulated'])
  expect(optimizer.natures).toEqual(['measured', 'measured', 'measured'])
})

it('reports a negative result when the optimizer proposes no change, and keeps the spend', async () => {
  const scripted = new ScriptedSearch([GOOD])
  const result = await runSearch(
    optimizerPorts(scripted, BASELINE, GOOD),
    scripted,
    BASELINE_SCORE,
    [BASELINE]
  )
  expect(result.shortlistPrompts).toBeUndefined()
  expect(result.codes).toContain('duplicate_candidate')
  expect(result.spend).toBeGreaterThan(0)
})

/** One scorer, keyed by artifact, so both arms are judged on identical development inputs. */
function scoreByPrompt(scripted: ScriptedSearch, results: ReadonlyMap<string, Result>): void {
  const artifacts = [artifact('draft 1'), artifact('draft 2')]
  const promptOf = new Map(
    artifacts.map((item) => [scripted.digestArtifact(item).definition, item.stages[0].prompt])
  )
  scripted.scorer.scriptOf = (request) => ({
    costMicros: 40,
    output: {
      score: JSON.parse(
        JSON.stringify(
          scoreFor(
            request.attemptId,
            configurationDigest(request.candidate.configuration),
            results.get(promptOf.get(request.candidate.configuration.definition.digest) ?? '') ??
              GOOD
          )
        )
      ) as JsonValue
    }
  })
}

it('reports a structured win when the plain draft is a cheaper regression at the same spend', async () => {
  const cheap: Result = { recall: 0.7, cost: 500 }
  const artifacts = [artifact('draft 1'), artifact('draft 2')]
  const limits = { ...LIMITS, attempts: 1 }
  const manualPorts = new ScriptedSearch([cheap])
  const manual = await runSearch(
    manualPorts,
    manualPorts,
    simulated(BASELINE_SCORE),
    artifacts,
    limits
  )
  const scripted = new ScriptedSearch([cheap])
  const ports = optimizerPorts(scripted, artifact('draft 2'), GOOD)
  scoreByPrompt(
    scripted,
    new Map([
      ['draft 1', cheap],
      ['draft 2', GOOD]
    ])
  )
  const optimizer = await runSearch(ports, scripted, BASELINE_SCORE, artifacts, limits)
  expect(manual.shortlistPrompts).toBeUndefined()
  expect(manual.standings).toEqual(['scored:rejected'])
  expect(optimizer.shortlistPrompts).toEqual([1])
  expect(optimizer.standings).toEqual(['scored:best'])
  expect(optimizer.spend).toBe(manual.spend)
})

it('reports a structured loss when the optimizer draft regresses and the plain draft wins at the same spend', async () => {
  const cheap: Result = { recall: 0.7, cost: 500 }
  const artifacts = [artifact('draft 1'), artifact('draft 2')]
  const limits = { ...LIMITS, attempts: 1 }
  const manualPorts = new ScriptedSearch([GOOD])
  const manual = await runSearch(
    manualPorts,
    manualPorts,
    simulated(BASELINE_SCORE),
    artifacts,
    limits
  )
  const scripted = new ScriptedSearch([GOOD])
  const ports = optimizerPorts(scripted, artifact('draft 2'), GOOD)
  scoreByPrompt(
    scripted,
    new Map([
      ['draft 1', GOOD],
      ['draft 2', cheap]
    ])
  )
  const optimizer = await runSearch(ports, scripted, BASELINE_SCORE, artifacts, limits)
  expect(manual.shortlistPrompts).toEqual([0])
  expect(manual.standings).toEqual(['scored:best'])
  expect(optimizer.shortlistPrompts).toBeUndefined()
  expect(optimizer.standings).toEqual(['scored:rejected'])
  expect(optimizer.spend).toBe(manual.spend)
  expect(optimizer.spend).toBeGreaterThan(0)
})

it('discards an optimizer draft that changes a protected input', async () => {
  const scripted = new ScriptedSearch([GOOD])
  const result = await runSearch(
    optimizerPorts(scripted, artifact('draft 1', { scoring: 'changed' }), GOOD),
    scripted,
    BASELINE_SCORE,
    [artifact('draft 1', { scoring: 'changed' })]
  )
  expect(result.shortlistPrompts).toBeUndefined()
  expect(result.codes).toContain('protected_path_changed')
})

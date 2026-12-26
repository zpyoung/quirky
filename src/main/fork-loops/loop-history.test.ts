import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { raceOf, rubricObjective } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import { adaptiveLoopStatus } from '../../shared/fork-loops/adaptive-loop-view'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopRecord } from '../../shared/plugins/loop-history'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { adaptiveLoop, budgetOf, scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import {
  createCheckpointHarness,
  createTradeoffLoop,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { LoopCheckpointStore } from './loop-checkpoint-store'
import type { LoopDatabase } from './loop-database'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import { everything, historyOf, pageOf, PROJECT, recordOf } from './loop-history.test-support'
import {
  approveDecision,
  insertDecision,
  settleInterruptedDecisions
} from './loop-owner-decision-store'
import { LoopService } from './loop-service'

const LOOP = 'loop-1'
const PERSON = { kind: 'desktop', paneKey: null, terminalHandle: null } as const
const SAME_FILES = { tree: () => 'same' }

afterEach(() => {
  vi.restoreAllMocks()
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

function serviceOf(h: Harness): LoopService {
  return new LoopService({
    store: h.store,
    runtime: h.runtime,
    driverDeps: h.deps,
    notify: vi.fn(),
    now: () => h.state.clock
  })
}

async function resume(h: Harness, service: LoopService): Promise<void> {
  await service.resume(LOOP)
  await vi.waitFor(() => expect(h.row().state).not.toBe('running'))
}

/** One good and one worse iteration; the loop then asks to go back to checkpoint 2. */
async function asking(kind: 'git' | 'folder' = 'git') {
  const workspace = createWorkspace(kind, { 'score.txt': '100\n', 'app.txt': 'start\n' })
  const h = createCheckpointHarness({
    workspace,
    paid: true,
    asksOwner: true,
    policy: kind === 'folder' ? { outputs: ['score.txt'] } : {},
    work: ['70\n', '90\n', '60\n'].map((score) => () => workspace.write('score.txt', score))
  })
  await h.run()
  const pending = h.service.get(LOOP)?.ownerDecisions?.pending
  if (!pending) {
    throw new Error('the loop asked nothing')
  }
  return {
    ...h,
    pending,
    answer: (answer: 'approve' | 'decline') =>
      h.ownerDecisions.decide({ loopId: LOOP, decisionId: pending.id, answer }, PERSON)
  }
}

const keysOf = (record: LoopRecord) => ({
  attempts: record.attempts.map(({ n, attempt }) => [n, attempt]),
  decisions: record.decisions.map(({ seq }) => seq),
  checkpoints: record.checkpoints.map(({ seq }) => seq),
  restores: record.restores.map(({ seq }) => seq),
  ownerDecisions: record.ownerDecisions.map(({ id }) => id)
})

describe('the record of a loop', () => {
  it('tells what an adaptive loop tried, went back to, asked and achieved', async () => {
    const h = await asking()
    h.state.clock += 60_000
    await h.answer('approve')
    await h.run()
    new LoopCheckpointStore(h.database).withdraw(LOOP, 3, 'the check was wrong')

    const record = recordOf(h)
    expect(record).toMatchObject({
      version: 1,
      purpose: 'live',
      workspace: 'git',
      state: 'open',
      pauseReason: 'cap-iterations',
      outcome: null,
      endedAt: null,
      iterations: 3,
      objective: {
        class: 'improve',
        revision: 1,
        signals: { command: 0, evaluator: 0, rubric: 0 }
      },
      policy: {
        preset: 'until-done',
        sessionPolicy: 'fresh',
        handoff: null,
        advice: null,
        pacing: 'on-idle',
        asksBeforeNext: false,
        checkpointRecovery: 'ask',
        limits: ['iterations'],
        edited: false
      },
      roles: { worker: { agent: 'claude', model: null }, judge: null },
      interventions: { steerNotes: 0, limitsLoosened: { personClient: 0, other: 0 } },
      omitted: {
        attempts: 0,
        decisions: 0,
        checkpoints: 0,
        restores: 0,
        ownerDecisions: 0,
        iterations: 0
      }
    })
    expect(
      record.attempts.map(({ n, attempt, disposition, restored, changedPaths }) => [
        n,
        attempt,
        disposition,
        restored,
        changedPaths
      ])
    ).toEqual([
      [1, 0, 'advanced', false, 1],
      [2, 0, 'regressed', false, 1],
      [3, 0, 'advanced', true, 1]
    ])
    expect(record.checkpoints.filter(({ withdrawn }) => withdrawn).map(({ seq }) => seq)).toEqual([
      3
    ])
    expect(record.checkpoints[1]).toMatchObject({
      attempt: { n: 1, attempt: 0 },
      objectiveRevision: 1,
      standing: 'better',
      eligible: true,
      withdrawn: false
    })
    expect(record.restores).toEqual([
      { seq: 1, at: expect.any(Number), checkpoint: 2, trigger: 'user', state: 'applied' }
    ])
    expect(record.ownerDecisions).toMatchObject([
      { kind: 'restore', state: 'applied', waitedMs: 60_000 }
    ])
    expect(record.decisions.at(-1)).toMatchObject({
      attempt: { n: 3, attempt: 0 },
      outcome: 'capped',
      reason: 'cap-iterations'
    })
  })

  it('tells how an adaptive loop in a plain folder ended, and what proved it', async () => {
    const h = createHarness({
      paid: true,
      workspace: 'folder',
      loop: { worktreeId: 'folder:notes', launchOverrides: { model: 'claude-opus-4-1' } },
      config: adaptiveLoop({ caps: { maxCostUsd: 5 } }),
      checks: [FAIL, PASS]
    })
    h.store.addSteerNote(LOOP, 'prefer small diffs')
    scriptTurns(h, [{ costUsd: 0.3 }, { costUsd: 0.5 }])
    await h.run()

    const record = recordOf(h)
    expect(record).toMatchObject({
      workspace: 'folder',
      state: 'ended',
      outcome: 'verified',
      endedAt: h.row().endedAt,
      objective: { class: 'complete', signals: { command: 1, evaluator: 0, rubric: 0 } },
      policy: { sessionPolicy: 'continue', limits: ['cost'] },
      roles: { worker: { agent: 'claude', model: 'claude-opus-4-1' }, judge: null },
      total: { cost: { micros: 800_000, quality: 'estimated' }, assumedMicros: 0, waitingMs: 0 },
      interventions: { steerNotes: 1 }
    })
    expect(record.total.activeMs).toBe(budgetOf(h).activeMs.spent)
    expect(record.attempts).toMatchObject([
      { steered: true, changedPaths: null, checks: { passed: 0, failed: 1 } },
      { cost: { micros: 500_000 }, checks: { passed: 1, failed: 0 }, sessionPolicy: 'continue' }
    ])
  })

  it('files a Standard loop with its iterations counted as omitted', async () => {
    const h = createHarness({ checks: [FAIL, PASS] })
    scriptTurns(h, [{ costUsd: 0.3 }, { costUsd: 0.5 }])
    await h.run()
    expect(recordOf(h)).toMatchObject({
      state: 'ended',
      outcome: 'verified',
      iterations: 2,
      objective: {
        class: 'standard',
        revision: null,
        signals: { command: 1, evaluator: 0, rubric: 0 }
      },
      total: {
        cost: { micros: 800_000, quality: 'estimated' },
        activeMs: h.row().activeMs,
        waitingMs: null
      },
      interventions: { limitsLoosened: null },
      attempts: [],
      decisions: [],
      omitted: { attempts: 0, iterations: 2 }
    })
  })
})

describe('the revision of a loop', () => {
  it('changes with every correction, and only then', async () => {
    const h = await asking()
    const checkpoints = new LoopCheckpointStore(h.database)
    const [, kept] = checkpoints.list(LOOP)
    if (!kept) {
      throw new Error('the loop kept no checkpoint')
    }
    let last = recordOf(h)
    const { revision: _first, ...unchanged } = last
    expect(recordOf(h)).toEqual(last)
    h.store.updateLoop(LOOP, { name: 'Another name' })
    expect(recordOf(h)).toEqual({ ...unchanged, revision: last.revision })

    const correct = (change: () => void): LoopRecord => {
      const { revision, ...before } = last
      change()
      last = recordOf(h)
      const { revision: next, ...after } = last
      expect(next).not.toBe(revision)
      expect(after).not.toEqual(before)
      return last
    }
    const keys = keysOf(last)
    expect(
      correct(() => checkpoints.rejudge(LOOP, 2, { ...kept, standing: 'same' })).checkpoints[1]
    ).toMatchObject({ standing: 'same' })
    expect(correct(() => checkpoints.withdraw(LOOP, 2, 'wrong')).checkpoints[1]).toMatchObject({
      withdrawn: true
    })
    expect(keysOf(last)).toEqual(keys)

    correct(() =>
      checkpoints.addRestore(LOOP, {
        checkpoint: 2,
        trigger: 'user',
        state: 'applying',
        iteration: null,
        changes: [],
        reason: null,
        diff: null
      })
    )
    const started = keysOf(last)
    expect(
      correct(() => checkpoints.rollBackRestore(LOOP, 1, 'failed', [])).restores
    ).toMatchObject([{ seq: 1, state: 'rolled-back' }])
    expect(keysOf(last)).toEqual(started)
  })

  it('changes when usage is read after the loop ended', async () => {
    const h = createHarness({ paid: true, config: adaptiveLoop(), ...SAME_FILES })
    h.tools.readSession.mockReturnValue('session-0')
    scriptTurns(h, [{ costUsd: 0.3 }])
    await h.run()
    const before = recordOf(h)
    expect(before.outcome).toBe('verified')

    await h.ledger.readLateUsage(h.row(), async () => ({
      costUsd: 0.5,
      isFinal: true,
      isPartial: false
    }))
    const after = recordOf(h)
    expect(after.revision).not.toBe(before.revision)
    expect(after.total.cost).toEqual({ micros: 500_000, quality: 'estimated' })
    expect(after.attempts[0]?.cost).toEqual({ micros: 500_000, quality: 'estimated' })
    expect(keysOf(after)).toEqual(keysOf(before))
  })

  it('changes when the last attempt is verified', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop(),
      ...SAME_FILES
    })
    const seen: LoopRecord[] = []
    const recordVerification = h.attempts.recordVerification.bind(h.attempts)
    vi.spyOn(h.attempts, 'recordVerification').mockImplementation((loop) => {
      seen.push(recordOf(h))
      recordVerification(loop)
      seen.push(recordOf(h))
    })
    await h.run()
    const verified = seen.findIndex(({ attempts }) => attempts[0]?.disposition === 'advanced')
    const [before, after] = seen.slice(verified - 1, verified + 1)
    expect(before?.attempts).toMatchObject([{ n: 1, attempt: 0, disposition: 'unverified' }])
    expect(after?.attempts).toMatchObject([{ n: 1, attempt: 0, disposition: 'advanced' }])
    expect(before?.revision).not.toBe(after?.revision)
  })
})

describe('what a loop could not measure', () => {
  /** A loop whose host died during its first turn, as the next host finds it. */
  async function interrupted(config: Partial<LoopConfig>): Promise<Harness> {
    const h = createHarness({ paid: true, config, ...SAME_FILES })
    h.steps.push(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
        })
    )
    h.driver.start()
    await vi.waitFor(() => expect(h.observeIteration).toHaveBeenCalled())
    serviceOf(h).start()
    return h
  }

  it('is null, for one attempt and for the loop', async () => {
    const record = recordOf(await interrupted(adaptiveLoop()))
    expect(record.attempts).toMatchObject([
      {
        disposition: 'interrupted',
        activeMs: null,
        waitingMs: null,
        cost: { micros: null, quality: 'unavailable' },
        checks: { passed: 0, failed: 0, unknown: 0 }
      }
    ])
    expect(record).toMatchObject({
      state: 'open',
      outcome: null,
      total: { cost: { micros: null, quality: 'unavailable' }, activeMs: null, waitingMs: null }
    })
    expect(recordOf(await interrupted({})).total).toMatchObject({ activeMs: null })
  })

  it('stays apart from an amount the owner typed in', async () => {
    const h = await interrupted(adaptiveLoop({ caps: { maxCostUsd: 5 } }))
    const [unmeasured] = budgetOf(h).unmeasured
    const accepted = h.ledger.acceptUnmeasured(LOOP, {
      opId: unmeasured?.operationId ?? '',
      assumedMicros: 700_000,
      assumedActiveMs: 60_000,
      by: 'desktop'
    })
    expect(accepted).toBe('accepted')
    const record = recordOf(h)
    expect(record.total).toEqual({
      cost: { micros: null, quality: 'unavailable' },
      assumedMicros: 700_000,
      activeMs: null,
      waitingMs: null
    })
    expect(record.attempts[0]).toMatchObject({
      cost: { micros: null, quality: 'unavailable' },
      activeMs: null
    })
    expect(record.interventions.limitsLoosened).toEqual({ personClient: 0, other: 0 })
  })

  it('keeps a typed amount out of an attempt whose judge did report its cost', async () => {
    const [signal] = TESTS_PASS.objective.kind === 'complete' ? TESTS_PASS.objective.signals : []
    if (!signal) {
      throw new Error('the goal has no signal')
    }
    const probe = { kind: 'evaluator', condition: 'It works' } as const
    const h = createHarness({
      paid: true,
      ...SAME_FILES,
      config: adaptiveLoop({
        adaptive: {
          ...TESTS_PASS,
          objective: { kind: 'complete', signals: [{ ...signal, probe }] }
        }
      })
    })
    h.tools.evaluate.mockImplementation(async ({ grant }) => {
      grant?.report({ costUsd: 0.02, quality: 'estimated' })
      return { verdict: 'met', reason: 'ok' }
    })
    await h.run()
    const { operations } = h.ledger.read(h.row()).state
    const worker = Object.values(operations).find(({ request }) => request.kind === 'worker')
    const accepted = h.ledger.acceptUnmeasured(LOOP, {
      opId: worker?.request.opId ?? '',
      assumedMicros: 700_000,
      assumedActiveMs: null,
      by: 'desktop'
    })
    expect(accepted).toBe('accepted')
    const measured = { micros: 20_000, quality: 'partial' }
    expect(recordOf(h)).toMatchObject({
      total: { cost: measured, assumedMicros: 700_000 },
      attempts: [{ cost: measured }]
    })
  })

  it('leaves the cost of a Standard loop partial once something is missing from it', async () => {
    const evaluated = createHarness({
      config: { done: { evaluator: { condition: 'It works' } } }
    })
    scriptTurns(evaluated, [{ costUsd: 0.3 }])
    await evaluated.run()
    expect(recordOf(evaluated)).toMatchObject({
      outcome: 'verified',
      objective: { signals: { command: 0, evaluator: 1 } },
      roles: { judge: 'claude' },
      total: { cost: { micros: 300_000, quality: 'partial' } }
    })

    const unread = createHarness({})
    await unread.run()
    expect(recordOf(unread).total.cost).toEqual({ micros: null, quality: 'unavailable' })
  })

  it('stays unknown for what a loop spent before it was adaptive', async () => {
    const becomeAdaptive = async (h: Harness): Promise<LoopRecord> => {
      const service = serviceOf(h)
      service.start()
      await service.edit(LOOP, { done: {}, adaptive: TESTS_PASS, askBeforeNext: false })
      await resume(h, service)
      return recordOf(h)
    }
    const evaluated = createHarness({
      paid: true,
      config: { askBeforeNext: true, done: { evaluator: { condition: 'It works' } } },
      ...SAME_FILES
    })
    evaluated.tools.evaluate.mockResolvedValue({ verdict: 'not-met', reason: 'no' })
    evaluated.tools.runCheck.mockResolvedValueOnce(FAIL)
    scriptTurns(evaluated, [
      { ms: 500, costUsd: 0.3 },
      { ms: 500, costUsd: 0.4 }
    ])
    await evaluated.run()
    const spent = await becomeAdaptive(evaluated)
    expect(spent).toMatchObject({
      outcome: 'verified',
      omitted: { iterations: 1 },
      total: { cost: { micros: 700_000, quality: 'partial' }, waitingMs: null }
    })
    expect(spent.total.activeMs).toBeGreaterThan(0)

    const lost = await interrupted({ askBeforeNext: true })
    lost.tools.runCheck.mockResolvedValueOnce(FAIL)
    scriptTurns(lost, [{ ms: 500, costUsd: 0.4 }])
    expect((await becomeAdaptive(lost)).total).toMatchObject({
      cost: { micros: 400_000, quality: 'partial' },
      activeMs: null,
      waitingMs: null
    })

    const unread = createHarness({ paid: true, config: { askBeforeNext: true }, checks: [FAIL] })
    await unread.run()
    expect((await becomeAdaptive(unread)).total.cost).toEqual({
      micros: null,
      quality: 'unavailable'
    })
  })

  it('never calls an open, stopped or unchecked loop a success', async () => {
    const stopped = createHarness({ config: { askBeforeNext: true }, checks: [FAIL] })
    await stopped.run()
    expect(recordOf(stopped)).toMatchObject({
      state: 'open',
      pauseReason: 'ask-before-next',
      outcome: null
    })
    await serviceOf(stopped).stop(LOOP, 'now')
    expect(recordOf(stopped)).toMatchObject({ state: 'ended', outcome: 'stopped' })

    const queue = createHarness({
      config: { promptSource: { kind: 'queue', repeatQueue: false }, done: {} },
      loop: { preset: 'queue' },
      queue: ['one']
    })
    await queue.run()
    expect(recordOf(queue)).toMatchObject({
      state: 'ended',
      outcome: 'finished-unverified',
      objective: { signals: { command: 0, evaluator: 0, rubric: 0 } }
    })
  })
})

describe('a goal that was met', () => {
  it('is verified only when the Loops page says so too', async () => {
    const h = createHarness({
      paid: true,
      workspace: 'folder',
      loop: { worktreeId: 'folder:notes' },
      config: adaptiveLoop({ protectedPaths: ['.env'] })
    })
    await h.run()
    const service = serviceOf(h)
    service.start()
    expect(recordOf(h)).toMatchObject({ pauseReason: 'protected-path', outcome: null })
    await resume(h, service)

    // the check passed, but nobody could see whether the folder's protected file changed
    const loop = service.get(LOOP)
    expect(loop?.state).toBe('completed')
    expect(loop && adaptiveLoopStatus(loop, h.state.clock)).toBe('result-unknown')
    expect(recordOf(h)).toMatchObject({ state: 'ended', outcome: 'finished-unverified' })
  })
})

describe('the text of a loop', () => {
  it('never leaves the host', async () => {
    const SECRET = 'zzmarker text'
    const h = createHarness({
      paid: true,
      loop: {
        name: `${SECRET} name`,
        slug: 'zzmarker-slug',
        launchOverrides: { model: `${SECRET} model` },
        pauseDetail: SECRET
      },
      config: adaptiveLoop({
        promptSource: { kind: 'queue', repeatQueue: false },
        protectedPaths: ['zzmarker/protected'],
        caps: { maxIterations: 1 },
        adaptive: {
          version: 1,
          evidenceScope: 'loop',
          objective: {
            kind: 'complete',
            signals: [
              {
                id: 'zzmarker-signal',
                label: SECRET,
                required: true,
                runWhen: 'every-iteration',
                probe: { kind: 'command', command: `echo ${SECRET}`, timeoutSeconds: 60 }
              }
            ]
          }
        }
      }),
      queue: [`${SECRET} task`, `${SECRET} second task`],
      diffFiles: ['zzmarker/file.ts'],
      ...SAME_FILES,
      checks: Array.from({ length: 4 }, () => ({ ...FAIL, stdoutTail: SECRET, stderrTail: SECRET }))
    })
    h.store.addSteerNote(LOOP, SECRET)
    h.runtime.readTerminal.mockResolvedValue({ tail: [SECRET] })
    h.steps.push(() => ({
      kind: 'settled',
      settledAt: h.state.clock,
      lastAssistantMessage: `LOOP_APPROACH: ${SECRET}\nLOOP_HYPOTHESIS: ${SECRET}`
    }))
    await h.run()
    const checkpoints = new LoopCheckpointStore(h.database)
    checkpoints.add(LOOP, {
      epoch: 0,
      objectiveRevision: 1,
      scope: 'zzmarker-scope',
      iteration: null,
      input: 'zzmarker-input',
      parentSeq: null,
      restoredFrom: null,
      tree: null,
      outputs: null,
      metrics: null,
      measures: null,
      standing: 'unknown',
      leads: false,
      eligible: false,
      ineligibleReason: SECRET,
      evidence: [],
      unmet: [],
      cost: { iterationsCompleted: 0, activeMs: 0, costUsd: null },
      unsavedReason: SECRET
    })
    checkpoints.withdraw(LOOP, 1, SECRET)
    checkpoints.addRestore(LOOP, {
      checkpoint: 1,
      trigger: 'user',
      state: 'conflict',
      iteration: null,
      changes: [],
      reason: SECRET,
      diff: SECRET
    })
    const db = h.database.connection()
    insertDecision(
      db,
      LOOP,
      {
        id: 'zzmarker-question',
        kind: 'restore',
        objectiveRevision: 1,
        proposedAt: 1,
        title: SECRET,
        reason: SECRET,
        evidenceIteration: null,
        preview: { files: [], moreFiles: 0, keeps: [SECRET], cannotUndo: [SECRET] }
      },
      null
    )
    // a code from a newer build is text this one doesn't know
    db.prepare("UPDATE restores SET source = 'zzmarker', state = 'zzmarker'").run()
    db.prepare(
      `UPDATE objective_decisions SET explanation_json = json_set(explanation_json, '$.reason', ?)`
    ).run(SECRET)

    const holdsMarker = (table: string): boolean =>
      JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes('zzmarker')
    expect(
      [
        'loops',
        'iterations',
        'queue_items',
        'steer_notes',
        'objective_revisions',
        'observations',
        'objective_decisions',
        'checkpoints',
        'restores',
        'loop_attempts',
        'loop_owner_decisions'
      ].filter((table) => !holdsMarker(table))
    ).toEqual([])
    const record = recordOf(h)
    expect(JSON.stringify(record)).not.toContain('zzmarker')
    expect(record.roles.worker.model).toBeNull()
    expect(record.decisions.map(({ reason }) => reason)).toContain(null)
    expect(record.restores).toMatchObject([{ trigger: null, state: null }])
  })

  it('cannot be tested with a guess at what a revision was made from', () => {
    const h = createHarness({ loop: { launchOverrides: { agentArgs: '--profile work' } } })
    h.store.insertLoop({ ...h.row(), id: 'loop-2' })
    const [first, twin] = pageOf(h.database).items
    expect(twin?.revision).not.toBe(first?.revision)
  })

  it('names no model when extra arguments could name another', () => {
    const h = createHarness({
      loop: { launchOverrides: { model: 'opus', agentArgs: '--model sonnet' } }
    })
    expect(recordOf(h).roles.worker).toEqual({ agent: 'claude', model: null })
  })
})

describe('limits that were loosened', () => {
  it('counts a person apart from whoever used the command line', async () => {
    const config = adaptiveLoop({ caps: { maxIterations: 1, maxCostUsd: 5 } })
    const h = createHarness({ paid: true, config, ...SAME_FILES, checks: [FAIL] })
    await h.run()
    const service = serviceOf(h)
    await service.edit(LOOP, { caps: { maxIterations: 1, maxCostUsd: 9 } }, {}, PERSON)
    await service.edit(LOOP, { caps: {} }, {}, { ...PERSON, kind: 'local-cli' })
    expect(recordOf(h).interventions.limitsLoosened).toEqual({ personClient: 1, other: 2 })

    const edit = (patch: Partial<LoopConfig>): void => {
      const events = h.ledger.events(LOOP).length
      h.ledger.changeLimits(LOOP, 'desktop', h.row, () => {
        h.store.updateLoop(LOOP, { config: { ...h.row().config, ...patch } })
        return h.row()
      })
      expect(h.ledger.events(LOOP).length).toBeGreaterThan(events)
    }
    // the ledger files a line for each change of the agent plan too, but no limit moved
    edit({ agents: TWO_AGENTS })
    // a race needs room for its workers, and nobody had set a limit on that
    edit({ race: raceOf(3) })
    expect(recordOf(h).interventions.limitsLoosened).toEqual({ personClient: 1, other: 2 })
    h.store.updateLoop(LOOP, { config: { ...h.row().config, budget: { maxConcurrency: 1 } } })
    edit({ budget: { maxConcurrency: 2 } })
    expect(recordOf(h).interventions.limitsLoosened).toEqual({ personClient: 2, other: 2 })
  })
})

describe('the result someone chose', () => {
  it('is told while the choice stands, with its own revision', async () => {
    const h = createTradeoffLoop([
      [90, 30],
      [80, 15],
      [70, 5]
    ])
    await h.run()
    const open = recordOf(h)
    expect(open.interventions.resultChosen).toBeNull()

    await h.checkpoints.choose(LOOP, 2, PERSON)
    const chosen = recordOf(h)
    expect(chosen.interventions.resultChosen).toEqual({ checkpoint: 2, personClient: true })
    expect(chosen.revision).not.toBe(open.revision)

    // an agent can use the command line too
    await h.checkpoints.choose(LOOP, 3, { ...PERSON, kind: 'local-cli' })
    expect(recordOf(h).interventions.resultChosen).toEqual({ checkpoint: 3, personClient: false })

    await h.checkpoints.choose(LOOP, null, PERSON)
    expect(recordOf(h)).toEqual(open)
  })
})

describe('how long the owner took to answer', () => {
  const RESTORE: Parameters<LoopCheckpointStore['addRestore']>[1] = {
    checkpoint: 1,
    trigger: 'user',
    state: 'applying',
    iteration: null,
    changes: [],
    reason: null,
    diff: null
  }

  function askToRestore(db: ReturnType<LoopDatabase['connection']>, proposedAt: number): void {
    insertDecision(
      db,
      LOOP,
      {
        id: 'question',
        kind: 'restore',
        objectiveRevision: 1,
        proposedAt,
        title: '',
        reason: '',
        evidenceIteration: null,
        preview: { files: [], moreFiles: 0, keeps: [], cannotUndo: [] }
      },
      {
        reference: {
          version: 1,
          loopId: LOOP,
          checkpoint: 1,
          objectiveRevision: 1,
          scope: 'loop',
          attempt: null,
          input: null,
          outputs: null,
          epoch: 0
        },
        token: 'token',
        paths: ['a']
      }
    )
  }

  it('is unknown while a question waits, and ends with the answer', async () => {
    const h = await asking()
    expect(recordOf(h).ownerDecisions).toMatchObject([{ state: 'pending', waitedMs: null }])
    h.state.clock += 90_000
    await h.answer('decline')
    expect(recordOf(h).ownerDecisions).toMatchObject([{ state: 'declined', waitedMs: 90_000 }])
  })

  it('does not count the restore itself, or the time until the app came back', () => {
    const h = createHarness({ paid: true, config: adaptiveLoop() })
    const db = h.database.connection()
    const asked = h.state.clock
    askToRestore(db, asked)
    approveDecision(db, { loopId: LOOP, id: 'question' }, { at: asked + 5000, answeredBy: 'x' })
    const checkpoints = new LoopCheckpointStore(h.database, () => asked + 5001)
    checkpoints.addRestore(LOOP, RESTORE)
    settleInterruptedDecisions(db, asked + 86_400_000)
    expect(recordOf(h).ownerDecisions).toMatchObject([{ state: 'unknown', waitedMs: 5001 }])
    checkpoints.rollBackRestore(LOOP, 1, 'interrupted', [])
    expect(recordOf(h).ownerDecisions).toMatchObject([{ state: 'failed', waitedMs: 5001 }])
  })

  it('is unknown when the approved restore never began, whatever was restored later', () => {
    const h = createHarness({ paid: true, config: adaptiveLoop() })
    const db = h.database.connection()
    const asked = h.state.clock
    askToRestore(db, asked)
    approveDecision(db, { loopId: LOOP, id: 'question' }, { at: asked + 5000, answeredBy: 'x' })
    settleInterruptedDecisions(db, asked + 6000)
    new LoopCheckpointStore(h.database, () => asked + 3_600_000).addRestore(LOOP, RESTORE)
    expect(recordOf(h).ownerDecisions).toMatchObject([{ state: 'failed', waitedMs: null }])
  })
})

describe('the session policy of an attempt', () => {
  it('stays what it was when the attempt began, and is fresh after a crash', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ askBeforeNext: true }),
      checks: Array.from({ length: 6 }, () => FAIL)
    })
    await h.run()
    const service = serviceOf(h)
    service.start()
    h.steps.push({ kind: 'crashed', exitCode: 1 })
    await resume(h, service)
    await service.edit(LOOP, { sessionPolicy: 'fresh' })
    await resume(h, service)

    const record = recordOf(h)
    expect(record.policy).toMatchObject({ sessionPolicy: 'fresh', edited: true })
    expect(
      record.attempts.map(({ n, attempt, sessionPolicy }) => [n, attempt, sessionPolicy])
    ).toEqual([
      [1, 0, 'continue'],
      [2, 0, 'continue'],
      [2, 1, 'fresh'],
      [3, 0, 'fresh']
    ])

    // without the decision nobody can tell which policy an edited loop had
    h.database.connection().prepare('DELETE FROM objective_decisions WHERE seq < 6').run()
    expect(recordOf(h).attempts[0]?.sessionPolicy).toBeNull()
  })
})

describe('a loop with a handoff policy', () => {
  it('tells how each attempt started, whatever the session policy says', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({
        sessionPolicy: 'continue',
        handoff: { version: 1, policy: 'clean' },
        referee: { version: 1, mode: 'advise' }
      }),
      checks: [FAIL, FAIL, PASS]
    })
    await h.run()
    const record = recordOf(h)
    expect(record.policy).toMatchObject({
      sessionPolicy: 'continue',
      handoff: 'clean',
      advice: 'advise'
    })
    expect(record.attempts.map(({ sessionPolicy }) => sessionPolicy)).toEqual([
      'fresh',
      'fresh',
      'fresh'
    ])

    h.database.connection().prepare('DELETE FROM handoffs WHERE n = 1').run()
    expect(recordOf(h).attempts[0]?.sessionPolicy).toBeNull()
  })

  it('says when the loop waits because a safe handoff was not possible', async () => {
    const h = createHarness({
      config: {
        handoff: {
          version: 1,
          policy: 'clean',
          resources: [
            { provider: 'notes', id: 'n1', revision: '1', digest: 'a'.repeat(64), required: true }
          ]
        }
      }
    })
    await h.run()
    expect(recordOf(h)).toMatchObject({ state: 'open', pauseReason: 'handoff', outcome: null })
  })
})

describe('reading many loops', () => {
  it('counts the decisions a long loop no longer has', async () => {
    const h = createHarness({ paid: true, config: adaptiveLoop(), checks: [PASS] })
    await h.run()
    const [decision] = h.store.listDecisions(LOOP, 1)
    if (!decision) {
      throw new Error('the loop decided nothing')
    }
    const { seq } = decision
    for (let added = 0; added < 205; added += 1) {
      h.store.recordDecision(LOOP, decision)
    }
    const record = recordOf(h)
    expect(record.decisions).toHaveLength(200)
    expect(record.decisions.at(-1)?.seq).toBe(seq + 205)
    expect(record.omitted.decisions).toBe(seq + 5)
  })

  it('pages in creation order, past changes and loops it cannot read', () => {
    const h = createHarness({})
    const base = h.row()
    const add = (id: string, rest = {}) => h.store.insertLoop({ ...base, id, ...rest })
    add('loop-2')
    add('loop-3')
    add('elsewhere', { executionHostId: 'ssh:box' })
    add('other', { worktreeId: 'wt-2' })
    const owns = (worktreeId: string): boolean => worktreeId === 'wt-1'
    const history = historyOf(h.database)
    const list = (cursor?: string) => history.list({ projectKey: PROJECT, cursor, limit: 2 }, owns)

    const first = list()
    expect(first.items).toHaveLength(2)
    expect(first.cursor).toBe(first.items[1]?.id)
    h.store.updateLoop('loop-1', { state: 'stopped' })
    add('loop-4')
    h.database.connection().prepare("UPDATE loops SET agent = 'gone' WHERE id = 'loop-3'").run()

    const second = list(first.cursor ?? '')
    expect(second.items).toHaveLength(2)
    expect(second.cursor).toBe(second.items[1]?.id)
    const [unreadable, overSsh] = second.items
    const third = list(second.cursor ?? '')
    expect(third.items).toHaveLength(1)
    expect(third.cursor).toBeNull()
    const [added] = third.items
    const read2 = (id = '') => history.read({ projectKey: PROJECT, id }, owns)
    expect(read2(overSsh?.id)).toMatchObject({ state: 'open' })
    const read = (id = '') => history.read({ projectKey: PROJECT, id }, owns)
    expect(() => read(unreadable?.id)).toThrow('loop_unreadable')
    expect(read(added?.id)).toMatchObject({ state: 'open' })
    expect(() => read('0'.repeat(64))).toThrow('loop_not_found')
    expect(() => list('0'.repeat(64))).toThrow('cursor_expired')
    expect(() =>
      history.read({ projectKey: 'project:p2', id: added?.id ?? '' }, everything)
    ).toThrow('loop_not_found')
  })
})

describe('who judged a loop', () => {
  it('records the verified judge for a Codex loop with a rubric', () => {
    const h = createHarness({})
    const config: LoopConfig = {
      ...h.row().config,
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: rubricObjective,
        assessor: 'claude'
      },
      done: {}
    }
    h.store.insertLoop({ ...h.row(), id: 'codex-rubric', agent: 'codex', config })
    const history = historyOf(h.database)
    const found = history
      .list({ projectKey: PROJECT, limit: 50 }, everything)
      .items.map(({ id }) => history.read({ projectKey: PROJECT, id }, everything))
      .find((record) => record.roles.worker.agent === 'codex')
    expect(found?.roles.judge).toBe('claude')
  })

  it('records no judge for an older Codex rubric loop with no selection', () => {
    const h = createHarness({})
    const config: LoopConfig = {
      ...h.row().config,
      adaptive: { version: 1, evidenceScope: 'loop', objective: rubricObjective },
      done: {}
    }
    h.store.insertLoop({ ...h.row(), id: 'codex-legacy', agent: 'codex', config })
    const history = historyOf(h.database)
    const found = history
      .list({ projectKey: PROJECT, limit: 50 }, everything)
      .items.map(({ id }) => history.read({ projectKey: PROJECT, id }, everything))
      .find((record) => record.roles.worker.agent === 'codex')
    expect(found?.roles.judge).toBeNull()
  })
})

describe('a damaged row', () => {
  it('hides only its own loop, and shows once it is repaired', () => {
    const h = createHarness({ paid: true, config: adaptiveLoop() })
    h.store.insertLoop({ ...h.row(), id: 'loop-2' })
    h.ledger.adopt(LOOP)
    const db = h.database.connection()
    const [healthy, other] = pageOf(h.database).items
    const read = (id = '') => historyOf(h.database).read({ projectKey: PROJECT, id }, everything)
    const [{ allowance_json: kept }] = z
      .tuple([z.object({ allowance_json: z.string() })])
      .parse(db.prepare('SELECT allowance_json FROM loop_budget_allowances').all())
    const store = db.prepare('UPDATE loop_budget_allowances SET allowance_json = ?')

    store.run('{')
    const [damaged, untouched] = pageOf(h.database).items
    expect(damaged?.id).toBe(healthy?.id)
    expect(damaged?.revision).not.toBe(healthy?.revision)
    expect(untouched).toEqual(other)
    expect(() => read(damaged?.id)).toThrow('loop_unreadable')
    expect(read(untouched?.id)).toMatchObject({ state: 'open' })

    store.run(kept)
    expect(pageOf(h.database).items).toEqual([healthy, other])
  })
})

describe('a loop that is being read', () => {
  async function scripted(isRead: boolean) {
    const options = {
      paid: true,
      config: adaptiveLoop({ caps: { maxIterations: 4 }, askBeforeNext: true }),
      ...SAME_FILES
    }
    let clock = 0
    const h = createHarness({ ...options, checks: [FAIL, FAIL] })
    const observe = (of: Harness): void => {
      const { changed } = of.deps
      of.deps.changed = (loopId) => {
        changed(loopId)
        if (isRead) {
          const db = of.database.connection()
          db.exec('PRAGMA query_only = ON')
          try {
            recordOf(of)
          } finally {
            db.exec('PRAGMA query_only = OFF')
          }
        }
      }
    }
    observe(h)
    scriptTurns(h, [{ ms: 500, costUsd: 0.3 }])
    await h.run()
    clock = h.state.clock

    const next = createHarness({ ...options, database: h.database, checks: [PASS] })
    next.state.clock = clock
    observe(next)
    scriptTurns(next, [{ ms: 700, costUsd: 0.4 }])
    const service = serviceOf(next)
    service.start()
    await resume(next, service)
    const { id: _id, createdAt: _created, ...row } = next.row()
    return {
      prompts: [...h.prompts, ...next.prompts],
      changes: [...h.changes, ...next.changes],
      attempts: next.attempts.report(next.row()),
      budget: budgetOf(next),
      decisions: next.store.listDecisions(LOOP).map(({ explanation }) => explanation),
      row
    }
  }

  it('runs, spends and ends the same as one that is not', async () => {
    const read = await scripted(true)
    expect(read.row.state).toBe('completed')
    expect(read).toEqual(await scripted(false))
  })
})

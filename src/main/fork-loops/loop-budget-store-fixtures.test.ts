import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  summarizeBudget,
  type BudgetAllowance,
  type BudgetEvent,
  type BudgetOutcome
} from '../../packages/plugin-sdk/budget-reservations'
import { BUDGET_FIXTURES } from '../../packages/plugin-sdk/budget-reservations-fixtures'
import type * as LoopBudgetTerms from '../../shared/fork-loops/loop-budget-terms'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import { TESTS_PASS } from './loop-budget.test-support'
import { LoopDatabase, type StoredLoop } from './loop-database'
import { LoopStore } from './loop-store'

type Terms = Required<Pick<BudgetAllowance, 'limits' | 'strict' | 'finalReserve'>>

const settings = vi.hoisted((): { terms: Terms } => ({
  terms: { limits: {}, strict: [], finalReserve: {} }
}))
vi.mock('../../shared/fork-loops/loop-budget-terms', async (importOriginal) => ({
  ...(await importOriginal<typeof LoopBudgetTerms>()),
  loopBudgetTerms: () => settings.terms
}))

/** Cases about what a loop's allowance never has, with what it does instead. */
const NOT_LOOPS: Record<string, string> = {
  'a reserve as large as its cap is a setup error':
    'the settings are checked before they are saved',
  'a hold made before the deadline cannot be sent after it': 'a loop has no deadline',
  'nested work stopped with late, repeated usage': 'nested work is one operation; see below',
  'missing price': 'a loop with a cost limit asks for an amount instead of accepting an unknown one'
}

let directory: string
let connection: LoopDatabase | null = null

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'loop-budget-fixtures-'))
})

afterEach(() => {
  connection?.close()
  connection = null
  rmSync(directory, { recursive: true, force: true })
})

/** A new process: nothing the last connection kept in memory is left. */
function reopen() {
  connection?.close()
  connection = new LoopDatabase(directory)
  const database = connection
  const loops = new LoopStore(database, () => 1)
  const budgets = new LoopBudgetStore(database, () => 1)
  return { loops, budgets, ledger: new LoopBudgetLedger(database, budgets, () => 1) }
}

function insertLoop(): void {
  reopen().loops.insertLoop({
    id: 'loop-1',
    worktreeId: 'folder:f1',
    workspaceKind: 'folder',
    executionHostId: 'local',
    name: 'Fix tests',
    slug: 'fix-tests-1',
    agent: 'claude',
    preset: 'until-done',
    state: 'running',
    config: {
      promptSource: { kind: 'repeat', body: 'go' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'continue',
      done: {},
      caps: {},
      noProgress: false,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false,
      adaptive: TESTS_PASS
    }
  })
}

function storedLoop({ loops }: ReturnType<typeof reopen>): StoredLoop {
  const loop = loops.getLoop('loop-1')
  if (!loop) {
    throw new Error('The loop is gone')
  }
  return loop
}

/** Applies one event in its own transaction. A granted limit is an edit of the loop's settings. */
function apply(event: BudgetEvent): BudgetOutcome {
  return reopen().budgets.update('loop-1', (transaction) => {
    const outcome = transaction.fold(event)
    if (event.type === 'grant' && outcome.ok && !outcome.replayed) {
      const { type: _type, now: _now, ...grant } = event
      transaction.granted(grant, grant.kind, 'host')
      const { limits, strict, finalReserve } = transaction.state.allowances.loop ?? settings.terms
      settings.terms = { limits, strict, finalReserve }
    }
    return outcome
  })
}

function totals() {
  const host = reopen()
  return summarizeBudget(host.budgets.read(storedLoop(host)).state, 'loop')
}

describe("the shared budget rules in a loop's own database, reopened after every step", () => {
  it.each(BUDGET_FIXTURES.filter(({ name }) => !NOT_LOOPS[name]))('$name', (fixture) => {
    const [opening, ...steps] = fixture.steps
    if (opening?.event.type !== 'open') {
      throw new Error('A case starts with its allowance')
    }
    const { limits, strict = [], finalReserve = {} } = opening.event.allowance
    settings.terms = { limits, strict, finalReserve }
    insertLoop()
    // the settings are the allowance, so it is never opened again and has no deadline to grant
    const own = steps.filter(
      ({ event }) => event.type !== 'open' && !(event.type === 'grant' && event.kind === 'deadline')
    )
    expect(own.map(({ event }) => apply(event))).toEqual(own.map(({ outcome }) => outcome))
    expect(totals()).toMatchObject(fixture.summary)
  })
})

it('charges a nested run and a correction once each when the loop is stopped before they report', async () => {
  settings.terms = { limits: { costMicros: 100 }, strict: [], finalReserve: {} }
  insertLoop()
  const nested = (opId: string, kind: 'nested-run' | 'correction', costMicros: number) =>
    [
      {
        type: 'reserve',
        now: 1,
        operation: {
          opId,
          digest: opId,
          allowanceId: 'loop',
          kind,
          pool: 'work',
          round: null,
          slots: 1,
          uses: {},
          metered: true,
          bound: { costMicros, activeMs: 1000 },
          boundKind: { costMicros: 'estimate', activeMs: 'estimate' }
        }
      },
      { type: 'dispatch', opId, now: 1 },
      { type: 'bind', opId, sourceKey: `session:${opId}`, baselineMicros: 0 }
    ] satisfies BudgetEvent[]
  for (const event of [...nested('run', 'nested-run', 60), ...nested('fix', 'correction', 40)]) {
    expect(apply(event)).toMatchObject({ ok: true })
  }
  expect(totals()).toMatchObject({ heldMicros: 100, remainingMicros: 0 })

  reopen().ledger.close('loop-1')
  for (const opId of ['run', 'fix']) {
    apply({ type: 'finish', opId, quality: 'unavailable', activeMs: 10 })
  }
  expect(totals()).toMatchObject({ spentMicros: null, heldMicros: 100 })

  const used = new Map([
    ['session:run', 0.000033],
    ['session:fix', 0.000007]
  ])
  const readLate = (host: ReturnType<typeof reopen>) =>
    host.ledger.readLateUsage(storedLoop(host), async ({ sourceKey }) => ({
      costUsd: used.get(sourceKey) ?? null,
      isPartial: false,
      isFinal: true
    }))
  const host = reopen()
  expect(await readLate(host)).toBe(true)
  expect(await readLate(host)).toBe(false)
  expect(await readLate(reopen())).toBe(false)
  expect(totals()).toMatchObject({ spentMicros: 40, reconciledMicros: 40, heldMicros: 0 })
  const [replacement] = nested('replacement', 'nested-run', 1)
  expect(replacement && apply(replacement)).toMatchObject({ ok: false, reason: 'allowance-closed' })
})

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { sha256 } from '../content-digest'
import { driftCaseWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES, type DriftCase } from '../fixtures/drift-cases'
import { DETECTOR } from './drift-contract'

/** Change it only together with a reason why the set itself had to change. */
const FROZEN = '5ec153d9dbfd21348baa6b2342f81ceae5b17b22de6d4e72177aa1d8109576fe'
const NOTE =
  'The cases were chosen by hand. These numbers describe this fixed set, not how often findings are right in practice.'

const answer = z.object({
  status: z.literal('ok'),
  findings: z.array(z.object({ observed: z.object({ completions: z.number() }) })),
  scenarios: z.tuple([
    z.object({
      runs: z.array(z.object({ result: z.string() })).max(1),
      retries: z.array(z.unknown()),
      insufficient: z.array(z.object({ reason: z.string() }))
    })
  ])
})

async function measured(one: DriftCase) {
  const { tool, host } = await driftCaseWorkspace(one)
  const { workspaceId } = host
  const { findings, scenarios } = answer.parse(await tool('find_behavior_drift', { workspaceId }))
  const [{ runs, retries, insufficient }] = scenarios
  return {
    id: one.id,
    covers: one.covers,
    truth: one.truth,
    result: runs[0]?.result ?? 'unknown',
    completions: findings.map(({ observed }) => observed.completions),
    // A retry has a row of its own, and it leaves a run open like any other doubt.
    doubts: [
      ...(retries.length > 0 ? ['retried'] : []),
      ...insufficient.map(({ reason }) => reason)
    ].sort()
  }
}
type Measured = Awaited<ReturnType<typeof measured>>

function measure(all: readonly Measured[]) {
  const conflicts = all.filter(({ truth }) => truth === 'conflict')
  const others = all.filter(({ truth }) => truth === 'no_conflict')
  const flagged = (some: readonly Measured[]) =>
    some.filter(({ result }) => result === 'counterexample')
  const unresolved = all.filter(({ result }) => result === 'unknown')
  const missed = conflicts.filter(({ result }) => result === 'none_seen')
  const share = (some: readonly unknown[], of: readonly unknown[]) => ({
    count: some.length,
    of: of.length
  })
  return {
    measures: {
      precision: share(flagged(conflicts), flagged(all)),
      missed: share(missed, conflicts),
      falseAlarms: share(flagged(others), others),
      unresolved: {
        ...share(unresolved, all),
        conflicts: unresolved.filter(({ truth }) => truth === 'conflict').length
      }
    },
    knownFaults: [...missed, ...flagged(others)].map(({ id, covers, result }) => ({
      id,
      covers,
      result
    }))
  }
}

it('gives every case of the frozen set its recorded result', async () => {
  const file = join(import.meta.dirname, '../fixtures/drift-cases.json')
  expect(sha256(readFileSync(file))).toBe(FROZEN)

  const cases: Measured[] = []
  for (const one of DRIFT_CASES) {
    cases.push(await measured(one))
  }
  expect(
    cases.map(({ id, result, completions, doubts }) => ({ id, result, completions, doubts }))
  ).toEqual(
    DRIFT_CASES.map(({ id, expected: { result, repeated, doubts } }) => ({
      id,
      result,
      completions: repeated.map(({ completions }) => completions),
      doubts: doubts.toSorted()
    }))
  )

  const report = { detector: DETECTOR, cases: cases.length, ...measure(cases), note: NOTE }
  const { QUIRKY_DRIFT_REPORT: path } = process.env
  if (path) {
    writeFileSync(path, `${JSON.stringify({ ...report, results: cases }, null, 2)}\n`)
  }
  expect(report).toMatchObject({
    cases: 27,
    measures: {
      precision: { count: 4, of: 6 },
      missed: { count: 1, of: 17 },
      falseAlarms: { count: 2, of: 10 },
      unresolved: { count: 18, of: 27, conflicts: 12 }
    },
    knownFaults: [{ id: 11 }, { id: 18 }, { id: 19 }]
  })
}, 60_000)

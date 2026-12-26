import { realpathSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { NOTHING_IMPORTED, importBaseline } from './baseline-import.ts'
import { isWithheld, readBaselineExport } from './baseline-export-v1.ts'
import { readJson, saveJson } from './json-file.mjs'

const USAGE = `Usage: node config/scripts/harness-benchmark/export-work-evidence.mjs <baseline.json> [more baselines] --out <work-evidence.json>

  Writes the attempts for "Import benchmark results" in Evaluations. Attempts at one task with the
  same configuration count there as tries of it, also when they are from several runs.`

const unknown = (reason) => ({ unknown: reason })
const standing = (check, passed) => ({
  check,
  status: passed ? 'passed' : 'failed',
  reason: null
})

/** What the independent check found, on contents that only this attempt had. */
function claimOf(record, verdict, name) {
  if (!verdict) {
    return null
  }
  const { startedAt, elapsedMs } = record.observation
  return {
    id: `${record.recordId}:${name}`,
    at: startedAt === null ? 0 : Date.parse(startedAt) + (elapsedMs ?? 0),
    input: { kind: 'benchmark-attempt', id: `${record.recordId}:${name}` },
    requirementRevision: record.snapshotDigest,
    standings: [
      standing('acceptance', verdict.acceptancePassed === verdict.acceptanceExpected),
      standing('regression', verdict.regressionPassed === verdict.regressionExpected),
      standing('unexpected-changes', verdict.unexpectedChanges === 0),
      standing('verified', verdict.verified)
    ],
    updates: []
  }
}

function spendOf({ currency, micros, quality }) {
  if (micros === null || currency === null) {
    return unknown('not_reported')
  }
  return {
    prices: [
      {
        currency,
        micros: Number(micros),
        basis: quality === 'estimated' ? 'estimate' : 'charge',
        table: null
      }
    ],
    requests: 1,
    unpriced: quality === 'partial' ? 1 : 0
  }
}

function configurationOf({ configurationDigest, configuration }) {
  return {
    id: configurationDigest,
    harness: configuration.harness,
    version: configuration.harnessVersion,
    engineVersion: configuration.engineVersion,
    platform: configuration.platform,
    modules: configuration.extensionSet
  }
}

/** One planned attempt as work evidence, from the baseline that holds its fullest copy. */
function workRecord(attempt, baseline) {
  const { corpus, arms } = baseline
  const set = `${corpus.corpusId}@${corpus.corpusVersion} ${corpus.corpusDigest.slice(0, 8)}`
  const { recordId, armId, configurationDigest, taskId, snapshotDigest, repetition } = attempt
  // Only this baseline may disclose its arm: a digest seen disclosed in another run must not
  // fill in an attempt this baseline withheld.
  const arm = arms.find(({ configurationDigest: digest }) => digest === configurationDigest)
  const missing = isWithheld(attempt) ? unknown('withheld') : null
  const startedAt = missing ? null : attempt.observation.startedAt
  const began = startedAt === null ? unknown('not_recorded') : Date.parse(startedAt)
  return {
    version: 1,
    id: `benchmark:${recordId}`,
    source: 'benchmark',
    run: {
      sessionId: null,
      workspaceId: null,
      workspaceKind: null,
      createdAt: began,
      continues: null,
      askedBy: null,
      delegatedBy: null,
      startedFreshFrom: null
    },
    task: {
      set,
      arm: [armId, configurationDigest.slice(0, 8), arm?.configuration.evidence ?? 'withheld'].join(
        ' '
      ),
      id: `${taskId} ${snapshotDigest.slice(0, 8)}`,
      repetition
    },
    rules: { 'run-records': '1' },
    configurations: arm ? [configurationOf(arm)] : [],
    attempts: [
      {
        id: recordId,
        agent: arm?.configuration.harness ?? armId,
        startedAt: began,
        origin: 'new',
        parent: null,
        end: attempt.status,
        configuration: arm ? configurationDigest : unknown('withheld'),
        trace: { state: 'off' },
        spend: missing ?? spendOf(attempt.cost)
      }
    ],
    claims: missing
      ? { count: missing, first: missing, newest: missing }
      : {
          count: attempt.final ? 1 : 0,
          first: claimOf(attempt, attempt.firstPass, 'first'),
          newest: claimOf(attempt, attempt.final, 'final')
        },
    corrections: missing ?? [],
    interventions: missing ?? attempt.interventions.followUps + attempt.interventions.humanRequests,
    elapsedMs: missing ?? attempt.observation.elapsedMs ?? unknown('not_recorded'),
    pullRequests: []
  }
}

export function workEvidenceFile(baselines) {
  const readings = baselines.map((value) => {
    const reading = readBaselineExport(value)
    if (!reading.ok) {
      throw new Error(`This baseline cannot be used:\n${reading.problems.join('\n')}`)
    }
    return reading.baseline
  })
  // The same baseline twice, or a withheld attempt later exported in full, is one attempt here too.
  let held = NOTHING_IMPORTED
  const contextOf = new Map()
  for (const baseline of readings) {
    const result = importBaseline(held, baseline)
    if (!result.ok) {
      throw new Error(`This baseline cannot be imported:\n${result.problems.join('\n')}`)
    }
    for (const attempt of [...baseline.records, ...baseline.withheld.records]) {
      if (result.imported.attempts.get(attempt.recordId) === attempt) {
        contextOf.set(attempt.recordId, baseline)
      }
    }
    held = result.imported
  }
  return {
    format: 'quirky-work-evidence',
    version: 1,
    records: [...held.attempts.values()].map((attempt) =>
      workRecord(attempt, contextOf.get(attempt.recordId))
    )
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' } }
  })
  if (positionals.length === 0 || !values.out) {
    throw new Error(USAGE)
  }
  const file = workEvidenceFile(await Promise.all(positionals.map(readJson)))
  await saveJson(values.out, file)
  console.log(`${file.records.length} attempts written`)
}

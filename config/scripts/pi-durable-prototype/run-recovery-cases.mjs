import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { findDifferences } from './expected-outcomes.mjs'
import {
  FAULT_SWEEP_ROUNDS,
  TRACE_EXPORT_SUPPORT,
  faultTrialDigest,
  faultTrialJobs,
  faultTrialManifest
} from './fault-manifest.mjs'
import { createKillSweep } from './kill-sweep.mjs'
import { OWNER_CASES } from './owner-cases.mjs'
import { RECOVERY_CASES } from './recovery-cases.mjs'
import { openRecoveryHost } from './recovery-host.mjs'

const { values: options } = parseArgs({
  options: {
    out: { type: 'string' },
    only: { type: 'string', default: '' },
    sweep: { type: 'string', default: String(FAULT_SWEEP_ROUNDS) },
    parallel: { type: 'string', default: '2' }
  }
})

const CONTROL = 'unguarded-control'
const NO_VIOLATIONS = {
  silentInputLoss: 0,
  duplicateMutations: 0,
  unauthorizedReplays: 0,
  simultaneousWriters: 0,
  unreportedUnknowns: 0
}

async function runCase(recoveryCase, profile, round) {
  const host = await openRecoveryHost({ ...recoveryCase.options, guarded: profile === 'guarded' })
  // A guarded violation always fails; a library one fails when it differs from the recorded finding.
  const expected = {
    ...NO_VIOLATIONS,
    ...(profile === 'library' ? recoveryCase.libraryViolations : {})
  }
  const base = {
    name: recoveryCase.name,
    ...(round === undefined ? {} : { round }),
    profile,
    category: categoryByName.get(recoveryCase.name) ?? 'other',
    interrupts: recoveryCase.interrupts,
    exitPoint: recoveryCase.exitPoint
  }
  try {
    await recoveryCase.run(host)
    const { violations, observed } = await host.inspect()
    if (profile === CONTROL) {
      return { ...base, passed: true, violations, observed }
    }
    const differences = [
      ...Object.keys(expected)
        .filter((key) => expected[key] !== violations[key])
        .map((key) => `${key}: expected ${expected[key]}, got ${violations[key]}`),
      ...findDifferences(recoveryCase.name, profile, observed)
    ]
    return {
      ...base,
      passed: differences.length === 0,
      violations,
      expected,
      ...(differences.length > 0 ? { differences } : {}),
      observed
    }
  } catch (error) {
    return { ...base, passed: false, expected, error: error.message }
  } finally {
    await host.dispose()
  }
}

const manifest = faultTrialManifest()
const faultDigest = faultTrialDigest(manifest)
const categoryByName = new Map(manifest.cases.map(({ name, category }) => [name, category]))
const jobs = [...RECOVERY_CASES, ...OWNER_CASES, ...createKillSweep(Number(options.sweep))]
  .filter(({ name }) => name.includes(options.only))
  .flatMap((recoveryCase) =>
    (recoveryCase.profiles ?? ['library', 'guarded']).flatMap((profile) =>
      Array.from({ length: recoveryCase.rounds ?? 1 }, (_, round) => [
        recoveryCase,
        profile,
        recoveryCase.rounds ? round + 1 : undefined
      ])
    )
  )
const results = []
let next = 0
await Promise.all(
  Array.from({ length: Number(options.parallel) }, async () => {
    while (next < jobs.length) {
      const index = next++
      results[index] = await runCase(...jobs[index])
      const { name, profile, passed, violations, differences, error } = results[index]
      const found = Object.entries(violations ?? {}).filter(([, count]) => count > 0)
      const detail =
        error ?? differences?.join('; ') ?? found.map(([key, count]) => `${key}=${count}`).join(' ')
      console.log(`${passed ? 'ok  ' : 'FAIL'} ${profile.padEnd(17)} ${name} ${detail}`)
    }
  })
)

const lock = JSON.parse(
  await readFile(new URL('../../../plugins/pi-durable/package-lock.json', import.meta.url), 'utf8')
)
const revisionOf = () => {
  if (/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? '')) {
    return process.env.GITHUB_SHA
  }
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}
const controls = results.filter((result) => result.profile === CONTROL)
const controlsCaught = controls.filter(({ violations }) =>
  Object.values(violations ?? {}).some((count) => count > 0)
).length
const guardedRounds = results.filter(
  ({ name, profile }) => profile === 'guarded' && name.startsWith('kill-anywhere-')
)
const kills = guardedRounds.flatMap(({ observed }) =>
  (observed?.lives ?? []).map((life, index) => ({ life, index }))
)
const totals = (profile) =>
  results
    .filter((result) => result.profile === profile)
    .reduce(
      (sum, { violations = {} }) => {
        for (const [key, count] of Object.entries(violations)) {
          sum[key] += count
        }
        return sum
      },
      { runs: results.filter((result) => result.profile === profile).length, ...NO_VIOLATIONS }
    )
const trialKey = ({ name, profile, round }) => `${name}|${profile}|${round ?? ''}`
const expectedKeys = new Set(faultTrialJobs(manifest).map(trialKey))
const recordedKeys = new Set(results.map(trialKey))
const coverage = {
  expected: expectedKeys.size,
  recorded: results.length,
  complete:
    results.length === expectedKeys.size && [...expectedKeys].every((key) => recordedKeys.has(key))
}
const outcomesOf = (profile) => {
  const own = results.filter((result) => result.profile === profile)
  return {
    runs: own.length,
    passed: own.filter(({ passed }) => passed).length,
    failed: own.filter(({ passed }) => !passed).length
  }
}
const partial = options.only !== '' || Number(options.sweep) !== FAULT_SWEEP_ROUNDS
const report = {
  faultDigest,
  faultVersion: manifest.version,
  sweepRounds: Number(options.sweep),
  frozenSweepRounds: FAULT_SWEEP_ROUNDS,
  revision: revisionOf(),
  partial,
  traceReplay: { ...TRACE_EXPORT_SUPPORT, trials: results.length },
  coverage,
  outcomes: {
    library: outcomesOf('library'),
    guarded: outcomesOf('guarded'),
    [CONTROL]: outcomesOf(CONTROL)
  },
  library: lock.packages['node_modules/@earendil-works/pi-durable'].version,
  runtime: process.versions.electron
    ? `Electron ${process.versions.electron} as Node ${process.versions.node}`
    : process.versions.bun
      ? `Bun ${process.versions.bun}`
      : `Node ${process.versions.node}`,
  platform: `${process.platform}-${process.arch}`,
  interruption: 'SIGKILL of the worker process. Power loss was not tested.',
  passed:
    jobs.length > 0 &&
    results.every((result) => result.passed) &&
    (controls.length === 0 || controlsCaught > 0) &&
    (partial || coverage.complete),
  randomKills: {
    whileReopening: kills.filter(({ life, index }) => index > 0 && life.during === 'reopen').length,
    total: kills.length,
    roundsWithStop: guardedRounds.filter(({ observed }) => observed?.stopAfterMs != null).length
  },
  controlRoundsThatWentWrong: `${controlsCaught} of ${controls.length}`,
  totals: { library: totals('library'), guarded: totals('guarded'), [CONTROL]: totals(CONTROL) },
  results
}
if (options.out) {
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`)
}
console.log(
  JSON.stringify({
    totals: report.totals,
    randomKills: report.randomKills,
    faultDigest: faultDigest.slice(0, 12),
    coverage: report.coverage,
    partial: report.partial
  })
)
process.exitCode = report.passed ? 0 : 1

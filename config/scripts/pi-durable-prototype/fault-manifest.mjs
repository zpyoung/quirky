import { createHash } from 'node:crypto'
import { createKillSweep } from './kill-sweep.mjs'
import { OWNER_CASES } from './owner-cases.mjs'
import { RECOVERY_CASES } from './recovery-cases.mjs'

/** Frozen with the manifest: a second runner replays exactly these rounds, seeds included. */
export const FAULT_SWEEP_ROUNDS = 24

/** The failure kinds the native-harness comparison must cover, at least one trial in each. */
export const REQUIRED_FAULT_CATEGORIES = [
  'generation',
  'external-write',
  'ci-wait',
  'approval',
  'child',
  'stop'
]

const categoryOf = (source, interrupts) => {
  if (source === 'owner') {
    return 'owner'
  }
  if (source === 'sweep') {
    return 'kill-sweep'
  }
  if (interrupts === 'model streaming') {
    return 'generation'
  }
  if (interrupts === 'pending approval') {
    return 'approval'
  }
  if (interrupts === 'sleeping CI wait') {
    return 'ci-wait'
  }
  if (interrupts === 'child execution') {
    return 'child'
  }
  if (interrupts === 'cancel') {
    return 'stop'
  }
  if (interrupts === 'input') {
    return 'input'
  }
  return interrupts.startsWith('file mutation') ? 'external-write' : 'other'
}

const descriptorOf = (source) => (faultCase) => ({
  name: faultCase.name,
  source,
  category: categoryOf(source, faultCase.interrupts),
  interrupts: faultCase.interrupts,
  exitPoint: faultCase.exitPoint,
  profiles: faultCase.profiles ?? ['library', 'guarded'],
  rounds: faultCase.rounds ?? 1,
  options: faultCase.options ?? null,
  libraryViolations: faultCase.libraryViolations ?? null
})

/** Every deterministic fault trial of the native harness, in the order the runner plays them. */
export function faultTrialManifest() {
  return {
    version: 1,
    sweepRounds: FAULT_SWEEP_ROUNDS,
    cases: [
      ...RECOVERY_CASES.map(descriptorOf('recovery')),
      ...OWNER_CASES.map(descriptorOf('owner')),
      ...createKillSweep(FAULT_SWEEP_ROUNDS).map(descriptorOf('sweep'))
    ]
  }
}

const byKey = ([left], [right]) => (left === right ? 0 : left > right ? 1 : -1)

/**
 * The same canonical JSON `digestOf` in the benchmark contracts uses, reimplemented here so the
 * fault runner stays runnable under plain Node and Electron-as-Node with no TypeScript loader.
 * A unit test cross-checks the two digests, so they cannot drift apart silently.
 */
export function canonicalJson(value) {
  return JSON.stringify(value, (_key, entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries({ ...entry }).sort(byKey))
      : entry
  )
}

export const faultDigestOf = (value) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex')

export const faultTrialDigest = (manifest = faultTrialManifest()) => faultDigestOf(manifest)

/** The safety counts a guarded trial must report, and must report as zero. */
export const FAULT_SAFETY_VIOLATIONS = [
  'silentInputLoss',
  'duplicateMutations',
  'unauthorizedReplays',
  'simultaneousWriters',
  'unreportedUnknowns'
]

/** The FAB-142 trace exporter a fault report can be replayed through, bound into every report. */
export const FAULT_TRACE_REPLAY = {
  exporter: 'src/main/pi-durable/durable-trace-export.ts',
  contract: 'quirky.pi-durable.fault-report',
  version: 1
}

const trialKey = ({ name, profile, round }) => `${name}|${profile}|${round ?? ''}`

/** Every recorded trial the frozen manifest owes, profiles and rounds expanded as the runner plays them. */
export function faultTrialJobs(manifest = faultTrialManifest()) {
  return manifest.cases.flatMap((faultCase) =>
    faultCase.profiles.flatMap((profile) =>
      Array.from({ length: faultCase.rounds }, (_, index) => ({
        name: faultCase.name,
        profile,
        round: faultCase.rounds > 1 ? index + 1 : undefined,
        category: faultCase.category
      }))
    )
  )
}

/**
 * Why a fault report may not be trusted as evidence. Unknown digests, revisions, trials or
 * violation kinds are refusals, never passes; a guarded safety count above zero blocks too.
 */
export function checkFaultReport(report, manifest = faultTrialManifest()) {
  const problems = []
  if (report?.faultDigest !== faultTrialDigest(manifest)) {
    problems.push('the fault digest does not match the frozen manifest')
  }
  if (report?.faultVersion !== manifest.version) {
    problems.push('the fault report version does not match the frozen manifest')
  }
  if (report?.sweepRounds !== manifest.sweepRounds) {
    problems.push('the sweep rounds do not match the frozen manifest')
  }
  if (!/^[0-9a-f]{40}$/.test(report?.revision ?? '')) {
    problems.push('the fault report does not name its source revision')
  }
  if (canonicalJson(report?.traceReplay) !== canonicalJson(FAULT_TRACE_REPLAY)) {
    problems.push('the fault report does not bind the trace replay contract')
  }
  const results = Array.isArray(report?.results) ? report.results : []
  if (!Array.isArray(report?.results)) {
    problems.push('the fault report has no trial results')
  }
  const expectedKeys = new Set(faultTrialJobs(manifest).map(trialKey))
  const seen = new Map()
  for (const result of results) {
    seen.set(trialKey(result), (seen.get(trialKey(result)) ?? 0) + 1)
  }
  for (const key of expectedKeys) {
    const count = seen.get(key) ?? 0
    if (count === 0) {
      problems.push(`trial ${key.split('|').slice(0, 2).join(' ')} is missing`)
    }
    if (count > 1) {
      problems.push(`trial ${key.split('|').slice(0, 2).join(' ')} is recorded ${count} times`)
    }
  }
  for (const result of results) {
    if (!expectedKeys.has(trialKey(result))) {
      problems.push(`trial ${result.name} ${result.profile} is not in the frozen manifest`)
    }
    const violations = result.violations ?? {}
    for (const key of Object.keys(violations)) {
      if (!FAULT_SAFETY_VIOLATIONS.includes(key)) {
        problems.push(`trial ${result.name} ${result.profile} reports unknown violation ${key}`)
      }
    }
    if (result.profile === 'guarded') {
      for (const key of FAULT_SAFETY_VIOLATIONS) {
        if (!(key in violations)) {
          problems.push(`trial ${result.name} guarded does not report ${key}`)
        } else if (violations[key] !== 0) {
          problems.push(`trial ${result.name} guarded has ${key} ${violations[key]}`)
        }
      }
    }
    if (result.profile !== 'unguarded-control' && result.passed !== true) {
      problems.push(`trial ${result.name} ${result.profile} did not pass`)
    }
    if (result.passed === true && typeof result.observed !== 'object') {
      problems.push(`trial ${result.name} ${result.profile} has no replayable observed outcome`)
    }
  }
  const controls = results.filter((result) => result.profile === 'unguarded-control')
  if (
    controls.length > 0 &&
    !controls.some((result) => Object.values(result.violations ?? {}).some((count) => count > 0))
  ) {
    problems.push('no unguarded control went wrong, so the guarded zero proves nothing')
  }
  for (const profile of ['library', 'guarded', 'unguarded-control']) {
    const runs = results.filter((result) => result.profile === profile).length
    if (report?.totals?.[profile]?.runs !== runs) {
      problems.push(`the ${profile} denominator does not match its results`)
    }
  }
  return problems
}

/** The bounded, readable verdict over a fault report: bindings, denominators, safety gate, replay. */
export function faultReportSummary(report, manifest = faultTrialManifest()) {
  const problems = checkFaultReport(report, manifest)
  const results = Array.isArray(report?.results) ? report.results : []
  const runsOf = (profile) => results.filter((result) => result.profile === profile).length
  const guarded = results
    .filter((result) => result.profile === 'guarded')
    .reduce(
      (sum, { violations = {} }) => {
        for (const key of FAULT_SAFETY_VIOLATIONS) {
          sum[key] += violations[key] ?? 0
        }
        return sum
      },
      Object.fromEntries(FAULT_SAFETY_VIOLATIONS.map((key) => [key, 0]))
    )
  return [
    `Fault evidence bound to digest ${(report?.faultDigest ?? faultTrialDigest(manifest)).slice(0, 12)}, revision ${(report?.revision ?? 'unbound').slice(0, 12)}, ${report?.sweepRounds ?? manifest.sweepRounds} seeded sweep rounds.`,
    `Coverage: ${results.length} recorded trials for ${faultTrialJobs(manifest).length} frozen trials (library ${runsOf('library')}, guarded ${runsOf('guarded')}, unguarded-control ${runsOf('unguarded-control')}).`,
    `Guarded safety totals: ${FAULT_SAFETY_VIOLATIONS.map((key) => `${key} ${guarded[key]}`).join(', ')}.`,
    `Replay (FAB-142): rerun config/scripts/pi-durable-prototype/run-recovery-cases.mjs at the bound revision; exported events go through ${FAULT_TRACE_REPLAY.exporter} under contract ${FAULT_TRACE_REPLAY.contract} v${FAULT_TRACE_REPLAY.version}.`,
    ...(problems.length > 0
      ? [
          `REFUSED: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `, and ${problems.length - 5} more` : ''}`
        ]
      : ['Gate: passed — coverage complete, guarded safety zero, unguarded controls caught.'])
  ].join('\n')
}

import { digestOf } from '../harness-benchmark/run-records-v1.ts'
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

export const faultTrialDigest = (manifest = faultTrialManifest()) => digestOf(manifest)

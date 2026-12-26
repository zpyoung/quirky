import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { digestOf } from '../harness-benchmark/run-records-v1.ts'
import { seededRandom } from './kill-sweep.mjs'
import {
  FAULT_SWEEP_ROUNDS,
  REQUIRED_FAULT_CATEGORIES,
  faultTrialDigest,
  faultTrialManifest
} from './fault-manifest.mjs'

const frozen = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fault-trials.json'), 'utf8'))

describe('the frozen fault trials', () => {
  it('match the cases the runner would play now', () => {
    expect(frozen).toEqual({ ...faultTrialManifest(), digest: faultTrialDigest() })
  })

  it('carry the digest of their own content', () => {
    const { digest, ...manifest } = frozen
    expect(digestOf(manifest)).toBe(digest)
  })

  it('cover every failure kind of the native-harness comparison', () => {
    const categories = new Set(frozen.cases.map(({ category }) => category))
    for (const category of REQUIRED_FAULT_CATEGORIES) {
      expect(categories.has(category)).toBe(true)
    }
  })

  it('name every trial once, sweep rounds and seeds included', () => {
    const names = frozen.cases.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    expect(frozen.sweepRounds).toBe(FAULT_SWEEP_ROUNDS)
    expect(names.filter((name) => name.startsWith('kill-anywhere-'))).toHaveLength(
      FAULT_SWEEP_ROUNDS
    )
    expect(seededRandom(7)()).toBe(seededRandom(7)())
  })
})

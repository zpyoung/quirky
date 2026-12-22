import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { C1_PAGE_CLOSURE } from './c1-page-closure'
import { C5_PAGE_CLOSURE } from './c5-page-closure'
import { BRIDGED_PARITY_EXCLUSIONS } from './divergence-classes'
import {
  pageClosureDrift,
  pageClosureExclusions,
  pageClosureTotals,
  type PageClosureObservation,
  type PageClosurePins
} from './page-closure'
import { readGolden } from '../rpc-recording/golden-recording'

const GOLDENS = resolve(import.meta.dirname, '../../../rpc-foundation/goldens')

const goldenIds = (pins: PageClosurePins) =>
  Object.values(pins).flatMap((family) => Object.keys(family))

/** The run a corpus that diverged exactly as the pin says would hand the rule. */
function asPinned(pins: PageClosurePins): Map<string, PageClosureObservation> {
  const run = new Map<string, PageClosureObservation>()
  for (const [family, goldens] of Object.entries(pins)) {
    for (const [id, verdict] of Object.entries(goldens)) {
      run.set(id, { family, verdict })
    }
  }
  return run
}

describe.each([
  { closure: 'C1', pins: C1_PAGE_CLOSURE, families: 20, goldens: 96 },
  { closure: 'C5', pins: C5_PAGE_CLOSURE, families: 25, goldens: 127 }
])('the $closure page closure', ({ pins, families, goldens }) => {
  it(`is the census the design named: ${families} families, ${goldens} goldens`, () => {
    const ids = goldenIds(pins)
    expect({ families: Object.keys(pins).length, goldens: ids.length }).toEqual({
      families,
      goldens
    })
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('pins goldens that exist, in the family the corpus records them under', () => {
    for (const [family, pinned] of Object.entries(pins)) {
      for (const id of Object.keys(pinned)) {
        // Reads through the corpus reader so there is one definition of a golden.
        const recorded = readGolden(GOLDENS, id)
        expect({ id, family: recorded.family }).toEqual({ id, family })
      }
    }
  })

  it('claims no golden the corpus does not have', () => {
    const corpus = new Set(
      readdirSync(GOLDENS)
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.replace(/\.json$/, ''))
    )
    expect(goldenIds(pins).filter((id) => !corpus.has(id))).toEqual([])
  })

  it('excludes a closure golden only into a class that has a reason', () => {
    const exclusions = pageClosureExclusions(pins)
    expect(exclusions.length).toBeGreaterThan(0)
    expect(exclusions.filter(([, name]) => BRIDGED_PARITY_EXCLUSIONS[name] === undefined)).toEqual(
      []
    )
  })

  it('says nothing when the run is the pin', () => {
    expect(pageClosureDrift(pins, asPinned(pins))).toEqual([])
  })

  it('names a closure golden that changed verdict', () => {
    const run = asPinned(pins)
    // Whichever golden it is, the verdict it moves to has to be one it is not already pinned to.
    const found = [...run].find(([, seen]) => seen.verdict !== 'params-undefined')
    if (found === undefined) {
      throw new Error('the pin is empty')
    }
    const [id, observation] = found
    run.set(id, { ...observation, verdict: 'params-undefined' })
    const drift = pageClosureDrift(pins, run)
    expect(drift.length).toBe(1)
    expect(drift[0]).toContain(id)
    expect(drift[0]).toContain(`pinned ${observation.verdict}, ran params-undefined`)
  })

  it('names a golden newly derived into a closure family, which no id list would', () => {
    const run = asPinned(pins)
    const [family] = Object.keys(pins)
    if (family === undefined) {
      throw new Error('the pin is empty')
    }
    run.set('matrix-arrived-1', { family, verdict: 'identical' })
    expect(pageClosureDrift(pins, run)).toEqual([
      `${family}: arrived matrix-arrived-1; left (none)`
    ])
  })

  it('names a closure golden the run stopped producing', () => {
    const run = asPinned(pins)
    const [family, pinned] = Object.entries(pins)[0] ?? []
    const [id] = Object.keys(pinned ?? {})
    if (family === undefined || id === undefined) {
      throw new Error('the pin is empty')
    }
    run.delete(id)
    expect(pageClosureDrift(pins, run)).toEqual([`${family}: arrived (none); left ${id}`])
  })

  it('ignores every golden outside the closure, which is most of the corpus', () => {
    const run = asPinned(pins)
    run.set('worktree-catalog-snapshot-unreadable-elsewhere', {
      family: 'session.diff-review',
      verdict: 'result-absent-settlement'
    })
    expect(pageClosureDrift(pins, run)).toEqual([])
  })
})

describe("the C5 page closure against C1's", () => {
  const added = Object.entries(C5_PAGE_CLOSURE).filter(([family]) => !(family in C1_PAGE_CLOSURE))

  // A per-id walk cannot see a table that is consistently wrong; counts can.
  it('pins how many goldens land in each class, which a per-id walk cannot see move', () => {
    expect(pageClosureTotals(C5_PAGE_CLOSURE)).toEqual({
      identical: 66,
      'result-absent-settlement': 49,
      'params-undefined': 7,
      'result-absent-stream-release': 3,
      'write-ordinal': 2
    })
    expect(pageClosureExclusions(C5_PAGE_CLOSURE).length).toBe(61)
  })

  it("inherits C1's families whole, with the verdicts C1 committed", () => {
    for (const [family, pinned] of Object.entries(C1_PAGE_CLOSURE)) {
      expect(C5_PAGE_CLOSURE[family], family).toEqual(pinned)
    }
    expect(Object.keys(C1_PAGE_CLOSURE).length).toBe(20)
  })

  it('adds five families and nothing else, all of them AI Vault', () => {
    expect(added.map(([family]) => family).sort()).toEqual([
      'aiVault.history',
      'aiVault.history-screen',
      'aiVault.resume-launch',
      'aiVault.resume-preparation',
      'settings.resume-metadata'
    ])
  })

  it('has a byte-identical golden in every family it adds, unlike C2 s five', () => {
    // So the pin on each of these means more than "the divergence kept its name".
    const wholly = added
      .filter(([, pins]) => !Object.values(pins).includes('identical'))
      .map(([family]) => family)
    expect(wholly).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { raceOf } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopRaceConfig } from '../../../../shared/fork-loops/loop-race-config'
import {
  createRaceDraft,
  enableRaceDraft,
  raceConfigFrom,
  raceDraftFrom,
  withApproaches,
  type RaceDraft
} from './race-draft'

const confirmed = (patch: Partial<RaceDraft> = {}): RaceDraft => ({
  ...enableRaceDraft(createRaceDraft(), { agent: 'claude' }),
  filesOnly: true,
  ...patch
})

describe('settings for competing approaches', () => {
  it.each<[string, LoopRaceConfig]>([
    ['side by side', raceOf(3)],
    ['in two waves', raceOf(4, { waves: 2 })],
    ['one at a time', raceOf(3, { waves: 3 })],
    [
      'with its own agents and limits',
      raceOf(2, {
        approaches: [
          { agent: 'codex', model: 'gpt-5', effort: 'high', hint: 'Cache the tokens' },
          { agent: 'claude', model: null, effort: null, hint: null }
        ],
        workerMinutes: 12.5,
        workerCostUsd: null,
        onStall: true,
        maxRaces: 4
      })
    ]
  ])('reads and writes a race %s without a change', (_name, race) => {
    expect(raceConfigFrom(raceDraftFrom(race), race)).toEqual({ race })
  })

  it('makes no race until a person confirms that the work only changes files', () => {
    expect(raceConfigFrom(createRaceDraft(), undefined)).toEqual({ race: undefined })
    expect(raceConfigFrom(confirmed({ filesOnly: false }), undefined)).toEqual({
      errors: ['raceFilesOnly']
    })
    expect(raceConfigFrom(confirmed(), undefined)).toMatchObject({
      race: { filesOnly: true, onStall: false, waves: 1, workerCostUsd: null }
    })
  })

  it('names every field that is wrong', () => {
    const wrong = confirmed({
      workerMinutes: '',
      wallMinutes: '0',
      workerCostUsd: '0',
      onStall: true,
      maxRaces: '1.5'
    })
    expect(raceConfigFrom(wrong, undefined)).toEqual({
      errors: ['raceWorkerMinutes', 'raceWorkerCost', 'raceWallMinutes', 'raceMaxRaces']
    })
  })

  it('goes back to independent work when the workers no longer fit the order', () => {
    const four = raceDraftFrom(raceOf(4, { waves: 2 }))
    const three = withApproaches(four, four.approaches.slice(1))
    expect(raceConfigFrom(three, undefined)).toMatchObject({ race: { waves: 1 } })
  })

  it('keeps settings that only a newer version can read, until they are turned off', () => {
    const newer: LoopRaceConfig = { ...raceOf(2), version: JSON.parse('2') }
    const draft = raceDraftFrom(newer)
    expect(raceConfigFrom(draft, newer)).toEqual({ race: newer })
    expect(raceConfigFrom({ ...draft, enabled: false }, newer)).toEqual({ race: undefined })
  })
})

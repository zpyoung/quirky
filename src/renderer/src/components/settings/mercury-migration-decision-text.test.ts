import { describe, expect, it, vi } from 'vitest'
import type {
  MercuryMigrationDecision,
  MercuryMigrationStatus
} from '../../../../shared/mercury-migration'

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name]))
}))

import { mercuryMigrationDecisionText } from './mercury-migration-decision-text'

function status(
  decision: MercuryMigrationDecision,
  engines: ('claude' | 'mercury')[],
  overrides: Partial<MercuryMigrationStatus> = {}
): MercuryMigrationStatus {
  return {
    stage: 'default',
    previewEnrolled: false,
    decision,
    decidedAt: null,
    offer: false,
    defaultEngine: 'claude',
    blockers: [],
    lastRun: null,
    slots: engines.map((engine, index) => ({
      profileKey: `profile-${index}`,
      role: index === 0 ? 'avatar' : 'bot',
      botId: index === 0 ? null : `bot-${index}`,
      label: `Profile ${index}`,
      engine,
      block: null,
      spendBlock: null,
      unattendedReady: false,
      conversationsKept: 0
    })),
    ...overrides
  }
}

const SPLIT = '1 of 2 run on Mercury. Review the move to see what the rest need.'
const ALL = 'The avatar and bots run on Mercury.'

describe('mercuryMigrationDecisionText', () => {
  it('reports a split left by a run cut short, whatever was last decided', () => {
    for (const decision of ['rolled-back', 'declined', 'migrated', 'undecided'] as const) {
      expect(mercuryMigrationDecisionText(status(decision, ['mercury', 'claude']))).toBe(SPLIT)
    }
    expect(
      mercuryMigrationDecisionText(
        status('undecided', ['claude', 'mercury'], { defaultEngine: 'mercury' })
      )
    ).toBe(SPLIT)
  })

  it('keeps each decision when every profile is where it left them', () => {
    expect(mercuryMigrationDecisionText(status('migrated', ['mercury', 'mercury']))).toBe(ALL)
    expect(mercuryMigrationDecisionText(status('rolled-back', ['claude', 'claude']))).toBe(
      'You moved back to Claude. Mercury stores stay on this host.'
    )
    expect(mercuryMigrationDecisionText(status('declined', ['claude', 'claude']))).toBe(
      'You chose to keep Claude. You can review the move any time.'
    )
  })

  it("says where the profiles are when a whole move outran its decision's record", () => {
    expect(mercuryMigrationDecisionText(status('rolled-back', ['mercury', 'mercury']))).toBe(ALL)
    expect(mercuryMigrationDecisionText(status('migrated', ['claude', 'claude']))).toBe(
      'The avatar and bots run on Claude. Nothing moves until you review it.'
    )
  })

  it('keeps the first-run wording for a new install that starts on Mercury', () => {
    expect(
      mercuryMigrationDecisionText(
        status('undecided', ['mercury', 'mercury'], { defaultEngine: 'mercury' })
      )
    ).toBe(
      'New profiles start on Mercury. Nothing runs or charges until you add a key and allow API charges.'
    )
  })

  it('offers the move by stage while nothing has moved', () => {
    expect(mercuryMigrationDecisionText(status('undecided', ['claude', 'claude']))).toBe(
      'Mercury is now the recommended engine for the avatar and bots. Nothing moves until you review it.'
    )
    expect(
      mercuryMigrationDecisionText(status('undecided', ['claude', 'claude'], { stage: 'preview' }))
    ).toBe('The avatar and bots run on Claude. Nothing moves until you review it.')
  })
})

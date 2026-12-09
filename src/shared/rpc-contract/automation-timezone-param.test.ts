import { describe, expect, it } from 'vitest'
import {
  AutomationCreate,
  AutomationUpdateFields,
  automationUpdateScheduleInputError
} from './automation-params'

const create = {
  name: 'Daily',
  prompt: 'Summarize',
  agentId: 'claude',
  rrule: '30 9 * * *',
  dtstart: 0
}

describe('automation timezone params', () => {
  it('refuses an unknown zone on create', () => {
    const result = AutomationCreate.safeParse({ ...create, timezone: 'Mars/Olympus' })
    expect(result.error?.issues[0]).toMatchObject({
      path: ['timezone'],
      message: expect.stringMatching(/Unknown time zone "Mars\/Olympus"/)
    })
  })

  it('accepts a known zone and an absent one', () => {
    for (const schema of [AutomationCreate, AutomationUpdateFields]) {
      expect(schema.safeParse({ ...create, timezone: 'America/New_York' }).success).toBe(true)
      expect(schema.safeParse(create).success).toBe(true)
    }
  })
})

// Why: an older client resends the stored schedule on every edit; refusing it would lock the record.
describe('automation edit schedule input', () => {
  const stored = { rrule: 'FREQ=DAILY;INTERVAL=2;BYHOUR=9;BYMINUTE=0', timezone: 'Mars/Olympus' }

  it('lets an edit resend a stored rule and zone the input rules now refuse', () => {
    expect(
      AutomationUpdateFields.safeParse({ rrule: stored.rrule, timezone: stored.timezone }).success
    ).toBe(true)
    expect(automationUpdateScheduleInputError(stored, { ...stored })).toBeNull()
  })

  it('refuses a changed rule or zone the input rules refuse', () => {
    expect(
      automationUpdateScheduleInputError(stored, { rrule: 'FREQ=DAILY;COUNT=3;BYHOUR=9;BYMINUTE=0' })
    ).not.toBeNull()
    expect(automationUpdateScheduleInputError(stored, { timezone: 'Venus/Maxwell' })).toMatch(
      /Unknown time zone "Venus\/Maxwell"/
    )
  })
})

import { describe, expect, it } from 'vitest'
import { AutomationCreate, AutomationUpdateFields } from './automation-params'

const create = {
  name: 'Daily',
  prompt: 'Summarize',
  agentId: 'claude',
  rrule: '30 9 * * *',
  dtstart: 0
}

describe('automation timezone params', () => {
  it('refuses an unknown zone', () => {
    for (const schema of [AutomationCreate, AutomationUpdateFields]) {
      const result = schema.safeParse({ ...create, timezone: 'Mars/Olympus' })
      expect(result.error?.issues[0]).toMatchObject({
        path: ['timezone'],
        message: expect.stringMatching(/Unknown time zone "Mars\/Olympus"/)
      })
    }
  })

  it('accepts a known zone and an absent one', () => {
    for (const schema of [AutomationCreate, AutomationUpdateFields]) {
      expect(schema.safeParse({ ...create, timezone: 'America/New_York' }).success).toBe(true)
      expect(schema.safeParse(create).success).toBe(true)
    }
  })
})

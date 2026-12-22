import { describe, expect, it } from 'vitest'
import { agentDataChangeSchema, agentDataValueSchema } from './agent-session-agent-data'

const PAYLOAD = { head: 'ok', byteLength: 2, digest: 'd'.repeat(64), truncated: false }
const VALUE = { key: 'status:build', format: 'text', payload: PAYLOAD, updatedAt: 1 }

describe('agent data values', () => {
  it('bounds the key and the format', () => {
    expect(agentDataValueSchema.safeParse({ ...VALUE, key: 'k'.repeat(128) }).success).toBe(true)
    for (const override of [{ key: '' }, { key: 'k'.repeat(129) }, { format: 'html' }]) {
      expect(agentDataValueSchema.safeParse({ ...VALUE, ...override }).success).toBe(false)
    }
  })

  it('drops an unreadable row id and keeps the value', () => {
    expect(agentDataValueSchema.parse({ ...VALUE, itemId: 7 })).toEqual(VALUE)
  })

  it('reads a change as values set and keys removed', () => {
    expect(agentDataChangeSchema.parse({ set: [VALUE], removed: ['widget:a'] })).toEqual({
      set: [VALUE],
      removed: ['widget:a']
    })
    expect(agentDataChangeSchema.safeParse({ set: [VALUE] }).success).toBe(false)
  })
})

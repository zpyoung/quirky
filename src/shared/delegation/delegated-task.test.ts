import { describe, expect, it } from 'vitest'
import { delegatedTaskRequestSchema } from './delegated-task'

const base = {
  kind: 'investigate',
  title: 'Read',
  question: 'What does it do?',
  deliverable: 'one line',
  paths: [],
  minutes: 10,
  budgetUsd: 1
} as const

describe('delegatedTaskRequestSchema routing fields', () => {
  it('keeps the exact old shape when no routing field is sent', () => {
    const parsed = delegatedTaskRequestSchema.parse({ ...base })
    expect('role' in parsed).toBe(false)
    expect('risk' in parsed).toBe(false)
    expect('localOnly' in parsed).toBe(false)
  })

  it('lets the permitted routing fields survive verbatim', () => {
    const parsed = delegatedTaskRequestSchema.parse({
      ...base,
      role: 'independent_review',
      risk: 'high',
      localOnly: true
    })
    expect(parsed.role).toBe('independent_review')
    expect(parsed.risk).toBe('high')
    expect(parsed.localOnly).toBe(true)
  })

  it('refuses fields that would bypass the owner policy', () => {
    for (const forbidden of [
      { provider: 'other' },
      { agent: 'other' },
      { permissions: ['write'] },
      { budgetMicros: 5 },
      { routing: { enabled: true } }
    ]) {
      expect(delegatedTaskRequestSchema.safeParse({ ...base, ...forbidden }).success).toBe(false)
    }
  })

  it('refuses unknown routing values', () => {
    expect(delegatedTaskRequestSchema.safeParse({ ...base, role: 'everything' }).success).toBe(
      false
    )
    expect(delegatedTaskRequestSchema.safeParse({ ...base, risk: 'critical' }).success).toBe(false)
    expect(delegatedTaskRequestSchema.safeParse({ ...base, localOnly: 'yes' }).success).toBe(false)
  })
})

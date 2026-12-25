import type { Invocation } from '@quirky/plugin-sdk'
import { expect, it } from 'vitest'
import { ownerActor } from './owner-actor'

const desktop: Invocation = { kind: 'desktop', subject: 'owner', projectKeys: [] }

it('names the person at this computer, and nobody for an agent or another device', () => {
  expect(ownerActor({ invocation: desktop })).toEqual({ kind: 'user', id: 'owner' })
  const others: Invocation[] = [
    { ...desktop, kind: 'paired-device' },
    { ...desktop, source: { agent: 'agent', session: 'session-1', workspace: 'workspace-1' } }
  ]
  for (const invocation of others) {
    expect(() => ownerActor({ invocation })).toThrow('scope_denied')
  }
})

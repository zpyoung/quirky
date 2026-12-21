import { describe, expect, it } from 'vitest'
import {
  decodeAgentSessionAvailabilityFrame,
  readAgentSessionRosterRevision
} from './agent-session-agent-availability'

function rows(...agents: unknown[]) {
  return [
    ...(decodeAgentSessionAvailabilityFrame({ type: 'availability', agents })?.values() ?? [])
  ]
}

const DETAIL = {
  kind: 'version-unsupported',
  found: '1.4.0',
  supported: '>=1.5.0 <2.0.0',
  install: 'brew install opensec-git/tap/pi-bolt'
}

describe('decodeAgentSessionAvailabilityFrame', () => {
  it('keeps the detail of a row beside its reason', () => {
    const row = { agent: 'pi-bolt-p0123456789', state: 'refused', reason: 'agent', detail: DETAIL }
    expect(rows(row)).toStrictEqual([row])
  })

  it('drops a detail it cannot read and keeps the row', () => {
    const row = { agent: 'codex', state: 'refused', reason: 'agent' }
    for (const detail of [{ kind: 'later-kind' }, { found: '1.0.0' }, 'missing', null]) {
      expect(rows({ ...row, detail })).toStrictEqual([row])
    }
  })

  it('drops one unreadable detail field and keeps the others', () => {
    expect(
      rows({
        agent: 'codex',
        state: 'refused',
        detail: {
          kind: 'program-missing',
          found: 'a'.repeat(65),
          supported: 3,
          install: 'a\nb'
        }
      })
    ).toEqual([{ agent: 'codex', state: 'refused', detail: { kind: 'program-missing' } }])
  })
})

describe('readAgentSessionRosterRevision', () => {
  it('reads the revision an availability frame carries', () => {
    expect(
      readAgentSessionRosterRevision({ type: 'availability', agents: [], rosterRevision: 3 })
    ).toBe(3)
  })

  it('answers nothing for an older host or a bad value', () => {
    for (const frame of [
      { type: 'availability', agents: [] },
      { type: 'availability', agents: [], rosterRevision: '3' },
      { type: 'availability', agents: [], rosterRevision: -1 },
      { type: 'other', rosterRevision: 3 },
      null
    ]) {
      expect(readAgentSessionRosterRevision(frame)).toBeUndefined()
    }
  })
})

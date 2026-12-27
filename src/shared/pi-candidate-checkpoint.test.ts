// The objective contract mobile and desktop clients both parse: allowed paths are optional,
// strict literal workspace-relative paths, and reading an objective needs no extra authority
// beyond the existing objective read.

import { describe, expect, it } from 'vitest'
import {
  normalizeObjectiveAllowedPath,
  normalizeObjectiveAllowedPaths,
  PiCandidateObjectiveStateSchema
} from './pi-candidate-checkpoint'
import { AgentSessionCandidateCheckpointObjectiveSetParams } from './rpc-contract/structured-agent-session-candidate-checkpoint-params'

describe('objective allowed paths', () => {
  it('keeps literal paths, including internal spaces, and folds only trailing-slash notation', () => {
    expect(normalizeObjectiveAllowedPath('src/a.ts')).toBe('src/a.ts')
    expect(normalizeObjectiveAllowedPath('my docs/a file.ts')).toBe('my docs/a file.ts')
    expect(normalizeObjectiveAllowedPath('src/')).toBe('src')
    expect(normalizeObjectiveAllowedPaths(['src/', 'src', 'docs/b.md'])).toEqual([
      'src',
      'docs/b.md'
    ])
  })

  it('never converts a backslash or edge-whitespace filename into a different path', () => {
    expect(normalizeObjectiveAllowedPath('a\\b.txt')).toBeNull()
    expect(normalizeObjectiveAllowedPath(' a.txt')).toBeNull()
    expect(normalizeObjectiveAllowedPath('a.txt ')).toBeNull()
    expect(normalizeObjectiveAllowedPaths(['src', 'a\\b.txt'])).toBeNull()
  })

  it('refuses absolute, escaping and dotted paths', () => {
    expect(normalizeObjectiveAllowedPath('/etc/passwd')).toBeNull()
    expect(normalizeObjectiveAllowedPath('../escape')).toBeNull()
    expect(normalizeObjectiveAllowedPath('./src/a.ts')).toBeNull()
    expect(normalizeObjectiveAllowedPath('src/../escape')).toBeNull()
    expect(normalizeObjectiveAllowedPath('')).toBeNull()
  })
})

describe('objective state reading (the mobile read path)', () => {
  it('parses a state carrying allowed paths with the same schema every client uses', () => {
    const parsed = PiCandidateObjectiveStateSchema.safeParse({
      current: {
        revision: 'host-obj-1',
        label: null,
        seq: 1,
        at: 1,
        allowedPaths: ['src', 'docs/b.md']
      },
      objectives: [
        { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
        { revision: 'host-obj-1', label: null, seq: 1, at: 1, allowedPaths: ['src', 'docs/b.md'] }
      ]
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.current.allowedPaths).toEqual(['src', 'docs/b.md'])
    }
  })

  it('still parses states from hosts that never set allowed paths', () => {
    const parsed = PiCandidateObjectiveStateSchema.safeParse({
      current: { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
      objectives: [{ revision: 'pi-objective-v1', label: null, seq: 0, at: null }]
    })
    expect(parsed.success).toBe(true)
  })

  it('accepts allowed paths in objective-set params and rejects converted ones', () => {
    const base = { sessionId: 'session-1', expectedCurrent: null }
    expect(
      AgentSessionCandidateCheckpointObjectiveSetParams.safeParse({
        ...base,
        allowedPaths: ['src']
      }).success
    ).toBe(true)
    expect(
      AgentSessionCandidateCheckpointObjectiveSetParams.safeParse({
        ...base,
        allowedPaths: ['a\\b.txt']
      }).success
    ).toBe(false)
    expect(
      AgentSessionCandidateCheckpointObjectiveSetParams.safeParse({
        ...base,
        allowedPaths: [' src']
      }).success
    ).toBe(false)
  })
})

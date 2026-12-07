import { describe, expect, it } from 'vitest'
import { isDebateDraft, parseDebateCommand } from './consult-debate-command'

describe('parseDebateCommand', () => {
  it('reads a saved peer, rounds and topic', () => {
    expect(parseDebateCommand('/debate @@neon 3 is a per-worktree cache right?')).toEqual({
      peer: { kind: 'name', name: 'neon' },
      rounds: 3,
      topic: 'is a per-worktree cache right?'
    })
  })

  it('leaves rounds out when none is given, and reads an ad hoc harness/model peer', () => {
    expect(parseDebateCommand('/debate @@claude/opus-4.1 tabs or spaces?')).toEqual({
      peer: { kind: 'name', name: 'claude/opus-4.1' },
      topic: 'tabs or spaces?'
    })
  })

  it('keeps a number outside the rounds range in the topic instead of clamping it', () => {
    expect(parseDebateCommand('/debate @@neon 2024 roadmap')).toEqual({
      peer: { kind: 'name', name: 'neon' },
      topic: '2024 roadmap'
    })
  })

  it('is null without a peer or a topic, and for anything that is not a debate', () => {
    expect(parseDebateCommand('/debate @@neon')).toBeNull()
    expect(parseDebateCommand('/debate @@neon   ')).toBeNull()
    expect(parseDebateCommand('/debate is it safe?')).toBeNull()
    expect(parseDebateCommand('/debate is it safe @@neon')).toBeNull()
    expect(parseDebateCommand('ask @@neon /debate 3 why')).toBeNull()
    expect(isDebateDraft('/debate @@neon')).toBe(true)
    expect(isDebateDraft('/debater x')).toBe(false)
  })
})

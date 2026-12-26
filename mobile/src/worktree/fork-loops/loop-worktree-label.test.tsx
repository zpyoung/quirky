import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { mountTree } from '../../test-support/mounted-react'
import type { LoopWorktreeSummary, PauseReason } from '../../../../src/shared/fork-loops/loop-types'
import { LoopWorktreeLabel, formatLoopWorktreeLabel } from './loop-worktree-label'

function summary(primary: Partial<LoopWorktreeSummary['primary']>): LoopWorktreeSummary {
  return {
    loopCount: 1,
    primary: { id: 'l1', name: 'l1', state: 'running', iterationsCompleted: 0, ...primary }
  }
}

describe('formatLoopWorktreeLabel', () => {
  it.each<[string, Partial<LoopWorktreeSummary['primary']>, string]>([
    [
      'shows the iteration against the cap when one is set',
      { iterationsCompleted: 3, maxIterations: 10 },
      'Loop 3/10 · running'
    ],
    [
      'shows the bare iteration count without a cap',
      { iterationsCompleted: 3 },
      'Loop 3 · running'
    ],
    ['spells needs-you with a space', { state: 'needs-you' }, 'Loop 0 · needs you'],
    [
      'names the pause reason',
      { state: 'paused', pauseReason: 'cap-iterations' },
      'Loop 0 · paused: iteration cap reached'
    ],
    [
      'writes hyphenated pause reasons as plain words',
      { state: 'paused', pauseReason: 'no-progress' },
      'Loop 0 · paused: no progress'
    ],
    [
      'unhyphenates a reason this client does not know',
      { state: 'paused', pauseReason: JSON.parse('"cap-future-thing"') },
      'Loop 0 · paused: cap future thing'
    ],
    ['falls back to bare paused without a reason', { state: 'paused' }, 'Loop 0 · paused'],
    [
      'says where a pending decision is answered',
      { state: 'paused', pauseReason: 'ask-before-next', goalStatus: 'decision' },
      'Loop 0 · decision needed on your computer'
    ],
    [
      'does not call an unproven end complete',
      { state: 'completed', goalStatus: 'result-unknown' },
      'Loop 0 · result unknown'
    ],
    [
      'keeps the pause reason for a goal that is only paused',
      { state: 'paused', pauseReason: 'user', goalStatus: 'paused' },
      'Loop 0 · paused: paused by you'
    ],
    [
      'says where the preferred result is chosen',
      { state: 'completed', goalStatus: 'verified', asksForResult: true },
      'Loop 0 · verified complete · choose a result on your computer'
    ],
    [
      'counts the approaches of a running race',
      { goalStatus: 'working', race: { state: 'running', workers: { total: 3, working: 2 } } },
      'Loop 0 · racing 3 approaches'
    ],
    [
      'says where a race is answered, also while the loop is paused',
      {
        state: 'paused',
        pauseReason: 'user',
        race: { state: 'needs-choice', workers: { total: 2, working: 0 } }
      },
      'Loop 0 · needs your choice on your computer'
    ],
    [
      'puts a pending decision before the race',
      {
        state: 'paused',
        goalStatus: 'decision',
        race: { state: 'conflict', workers: { total: 2, working: 0 } }
      },
      'Loop 0 · decision needed on your computer'
    ],
    [
      'keeps the ordinary label for a race state this client does not know',
      {
        goalStatus: 'working',
        race: { state: JSON.parse('"merging"'), workers: { total: 2, working: 0 } }
      },
      'Loop 0 · working'
    ],
    [
      'keeps the ordinary label for a goal status this client does not know',
      { state: 'running', goalStatus: JSON.parse('"exploring"') },
      'Loop 0 · running'
    ]
  ])('%s', (_name, primary, label) => {
    expect(formatLoopWorktreeLabel(summary(primary))).toBe(label)
  })

  it('maps every pause reason to text without hyphens', () => {
    const reasons: PauseReason[] = [
      'user',
      'cap-iterations',
      'cap-time',
      'cap-cost',
      'no-progress',
      'protected-path',
      'agent-blocked',
      'agent-decide',
      'crashed',
      'usage-limit',
      'interrupted-by-restart',
      'unverifiable',
      'ask-before-next',
      'queue-exhausted',
      'measurement-unavailable',
      'checkpoint-recovery',
      'handoff'
    ]
    for (const reason of reasons) {
      const label = formatLoopWorktreeLabel(summary({ state: 'paused', pauseReason: reason }))
      expect(label.startsWith('Loop 0 · paused: ')).toBe(true)
      expect(label.slice('Loop 0 · paused: '.length)).not.toMatch(/-/)
    }
  })

  it('labels ended loops by their state', () => {
    expect(formatLoopWorktreeLabel(summary({ state: 'completed', iterationsCompleted: 5 }))).toBe(
      'Loop 5 · completed'
    )
    expect(formatLoopWorktreeLabel(summary({ state: 'stopped' }))).toBe('Loop 0 · stopped')
  })
})

describe('LoopWorktreeLabel', () => {
  const render = (loop: LoopWorktreeSummary | undefined) =>
    mountTree(createElement(LoopWorktreeLabel, { loop })).toJSON()

  it('renders nothing when the host sent no loop', () => {
    expect(render(undefined)).toBeNull()
  })

  it('renders the label text', () => {
    const tree = render(summary({ iterationsCompleted: 2, maxIterations: 8 }))
    expect(JSON.stringify(tree)).toContain('Loop 2/8 · running')
  })
})

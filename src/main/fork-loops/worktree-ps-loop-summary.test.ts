import { describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  makeAdaptiveLoop
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopSnapshot, LoopWorktreeSummary } from '../../shared/fork-loops/loop-types'
import { LoopStoreError } from './loop-database'
import type { LoopService } from './loop-service'
import { attachWorktreeLoopSummaries, summarizeWorktreeLoops } from './worktree-ps-loop-summary'

function loop(overrides: Partial<LoopSnapshot> & { id: string }): LoopSnapshot {
  return {
    worktreeId: 'repo::/wt',
    name: overrides.id,
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'go' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: {},
      caps: {},
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    },
    state: 'running',
    iterationsCompleted: 0,
    detached: false,
    skippedTicks: 0,
    activeMs: 0,
    recentIterations: [],
    ...overrides
  }
}

describe('summarizeWorktreeLoops', () => {
  it('returns undefined when the worktree has no loops', () => {
    expect(summarizeWorktreeLoops([], 'repo::/wt')).toBeUndefined()
    expect(
      summarizeWorktreeLoops([loop({ id: 'a', worktreeId: 'repo::/other' })], 'repo::/wt')
    ).toBeUndefined()
  })

  it('prefers a running loop over a newer paused one', () => {
    const summary = summarizeWorktreeLoops(
      [
        loop({ id: 'newer-paused', state: 'paused', pauseReason: 'user' }),
        loop({ id: 'older-running', state: 'running', iterationsCompleted: 4 })
      ],
      'repo::/wt'
    )
    expect(summary?.primary.id).toBe('older-running')
    expect(summary?.loopCount).toBe(2)
  })

  it('treats needs-you like running when picking the primary', () => {
    const summary = summarizeWorktreeLoops(
      [loop({ id: 'paused', state: 'paused' }), loop({ id: 'asking', state: 'needs-you' })],
      'repo::/wt'
    )
    expect(summary?.primary.id).toBe('asking')
  })

  it('takes the first listed loop when none is live', () => {
    const summary = summarizeWorktreeLoops(
      [loop({ id: 'recent', state: 'completed' }), loop({ id: 'old', state: 'stopped' })],
      'repo::/wt'
    )
    expect(summary?.primary.id).toBe('recent')
  })

  it('says that a result has to be chosen only while there is one to choose', () => {
    const asks = (options: number) =>
      summarizeWorktreeLoops(
        [
          loop({
            id: 'a',
            state: 'completed',
            resultQuestion: { reason: 'choice_no_longer_valid', options }
          })
        ],
        'repo::/wt'
      )?.primary
    expect(asks(2)).toMatchObject({ asksForResult: true })
    expect(asks(0)).not.toHaveProperty('asksForResult')
  })

  it('mentions a race only while it runs or waits for an answer', () => {
    const raceIn = (state: 'running' | 'needs-choice' | 'applied') =>
      summarizeWorktreeLoops(
        [
          loop({
            id: 'a',
            race: { id: 'race-1', revision: 3, state, workers: { total: 3, working: 0 } }
          })
        ],
        'repo::/wt'
      )?.primary.race
    expect(raceIn('running')).toMatchObject({ state: 'running', workers: { total: 3 } })
    expect(raceIn('needs-choice')).toMatchObject({ state: 'needs-choice' })
    expect(raceIn('applied')).toBeUndefined()
  })

  it('takes the most recently updated of several live loops', () => {
    const summary = summarizeWorktreeLoops(
      [loop({ id: 'first', state: 'needs-you' }), loop({ id: 'second', state: 'running' })],
      'repo::/wt'
    )
    expect(summary?.primary.id).toBe('first')
  })

  it('projects the primary fields and omits unset optionals', () => {
    const plain = summarizeWorktreeLoops([loop({ id: 'a', iterationsCompleted: 2 })], 'repo::/wt')
    expect(plain).toEqual({
      loopCount: 1,
      primary: { id: 'a', name: 'a', state: 'running', iterationsCompleted: 2 }
    })
    const detailed = summarizeWorktreeLoops(
      [
        loop({
          id: 'b',
          state: 'paused',
          pauseReason: 'cap-iterations',
          iterationsCompleted: 10,
          config: { ...loop({ id: 'b' }).config, caps: { maxIterations: 10 } }
        })
      ],
      'repo::/wt'
    )
    expect(detailed?.primary).toEqual({
      id: 'b',
      name: 'b',
      state: 'paused',
      pauseReason: 'cap-iterations',
      iterationsCompleted: 10,
      maxIterations: 10
    })
  })

  it('adds the goal status of an adaptive loop beside its unchanged state', () => {
    const adaptive = makeAdaptiveLoop(completeObjective, null, {
      worktreeId: 'repo::/wt',
      state: 'completed'
    })
    expect(summarizeWorktreeLoops([adaptive], 'repo::/wt')?.primary).toMatchObject({
      state: 'completed',
      goalStatus: 'result-unknown'
    })
  })
})

describe('attachWorktreeLoopSummaries', () => {
  function psSummary(worktreeId: string): { worktreeId: string; loop?: LoopWorktreeSummary } {
    return { worktreeId }
  }

  it('sets loop only on worktrees that have loops', () => {
    const summaries = new Map([
      ['repo::/wt', psSummary('repo::/wt')],
      ['repo::/quiet', psSummary('repo::/quiet')]
    ])
    const service = { list: vi.fn(() => [loop({ id: 'a' })]) }
    attachWorktreeLoopSummaries(summaries, () => service)
    expect(summaries.get('repo::/wt')?.loop?.primary.id).toBe('a')
    expect(summaries.get('repo::/quiet')).not.toHaveProperty('loop')
  })

  it('omits the field when the runtime has no loop service', () => {
    const summaries = new Map([['repo::/wt', psSummary('repo::/wt')]])
    attachWorktreeLoopSummaries(summaries, () => {
      throw new LoopStoreError('loop_runtime_unavailable', 'no loops')
    })
    expect(summaries.get('repo::/wt')).not.toHaveProperty('loop')
  })

  it('never fails the listing when the loop store throws', () => {
    const summaries = new Map([['repo::/wt', psSummary('repo::/wt')]])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service: Pick<LoopService, 'list'> = {
      list: () => {
        throw new Error('db locked')
      }
    }
    attachWorktreeLoopSummaries(summaries, () => service)
    expect(summaries.get('repo::/wt')).not.toHaveProperty('loop')
    warn.mockRestore()
  })
})

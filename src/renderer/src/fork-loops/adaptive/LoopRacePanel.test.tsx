// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  pendingRestore,
  raceOf
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { LOOPS_RACES_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import { INELIGIBLE_TEXT } from '../../../../shared/fork-loops/loop-agent-eligibility'
import type { LoopRestorePreview } from '../../../../shared/fork-loops/loop-checkpoint'
import type { LoopRaceView } from '../../../../shared/fork-loops/loop-race'
import {
  raceRefusalText,
  type RaceRefusal
} from '../../../../shared/fork-loops/loop-race-eligibility'
import {
  RACE_REASONS,
  RACE_WORKER_REASONS,
  RACE_WORKER_UNSEEN
} from '../../../../shared/fork-loops/loop-race-reasons'
import {
  checkedMeasurement,
  measuredNumber,
  raceView,
  raceWorker
} from '../../../../shared/fork-loops/loop-race-view.test-fixture'
import { checkpointView } from '../../../../shared/fork-loops/loop-result-comparison.test-fixture'
import type { LoopConfig, LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { LOCAL_LOOP_HOST } from '../loop-host'
import { LoopRacePanel } from './LoopRacePanel'

const mocks = vi.hoisted(() => {
  const repos: { id: string; kind: 'git' | 'folder' }[] = []
  return { state: { repos }, hostId: { current: 'local' } }
})
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    { getState: () => mocks.state }
  )
}))
vi.mock('@/lib/resolved-worktree-execution-host', () => ({
  getResolvedExecutionHostIdForWorktree: () => mocks.hostId.current
}))

const api = {
  races: vi.fn(),
  startRace: vi.fn(),
  answerRace: vi.fn(),
  previewRestore: vi.fn(),
  exportCheckpoint: vi.fn()
}
const revisions = { action: 3, config: 1 }
const RACING = ['loops.v1', LOOPS_RACES_RUNTIME_CAPABILITY]
const goal = {
  constraints: [
    {
      id: 'lint',
      probe: { kind: 'command' as const, command: 'pnpm lint', timeoutSeconds: 60 }
    }
  ]
}

function loopWith(
  overrides: Partial<LoopSnapshot> = {},
  config: Partial<LoopConfig> = {},
  objective: Parameters<typeof makeAdaptiveLoop>[0] = completeObjective
): LoopSnapshot {
  return makeAdaptiveLoop(
    objective,
    null,
    { worktreeId: 'repo::/work', state: 'paused', revisions, ...overrides },
    { config: { race: raceOf(2), ...config }, goal }
  )
}

function renderPanel(loop: LoopSnapshot, capabilities: readonly string[] | null = RACING): void {
  const { adaptive } = loop.config
  if (!adaptive) {
    throw new Error('the fixture loop has no goal')
  }
  render(
    <LoopRacePanel
      loop={loop}
      adaptive={adaptive}
      host={LOCAL_LOOP_HOST}
      capabilities={capabilities}
    />
  )
}

/** The loop as its host lists it while `race` is its latest one. */
async function openWith(
  race: LoopRaceView,
  { loop = {}, earlier = [] }: { loop?: Partial<LoopSnapshot>; earlier?: LoopRaceView[] } = {}
): Promise<void> {
  api.races.mockResolvedValue([race, ...earlier])
  renderPanel(
    loopWith({
      race: {
        id: race.id,
        revision: race.revision,
        state: race.state,
        workers: { total: race.workers.length, working: 0 }
      },
      ...loop
    })
  )
  if (race.endedAt !== null) {
    fireEvent.click(screen.getByRole('button', { name: 'Competing approaches' }))
  }
  await screen.findByRole('region', { name: race.purpose === 'compare' ? 'Comparison' : 'Race' })
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const worker = (lane: number): HTMLElement =>
  screen.getByRole('listitem', { name: `Worker ${lane}` })
const ended = (overrides: Partial<LoopRaceView>): LoopRaceView =>
  raceView({ state: 'kept', endedAt: 9_000, alternatives: [], ...overrides })

const preview: LoopRestorePreview = {
  reference: checkpointView(3).reference,
  token: 'token-1',
  files: [
    { path: 'src/parser.ts', change: 'replace', owner: 'loop', state: 'ready', reason: null },
    {
      path: 'mine.ts',
      change: 'replace',
      owner: 'other',
      state: 'needs-consent',
      reason: 'it changed since the race started'
    }
  ],
  diff: '-1\n+2\n',
  diffTruncated: false,
  effects: [],
  recovery: { state: 'full', reasons: [] }
}

beforeEach(() => {
  for (const call of Object.values(api)) {
    call.mockReset()
  }
  api.races.mockResolvedValue([])
  api.previewRestore.mockResolvedValue(preview)
  mocks.state.repos = [{ id: 'repo', kind: 'git' }]
  mocks.hostId.current = 'local'
  Object.defineProperty(window, 'api', { configurable: true, value: { loops: api } })
})
afterEach(cleanup)

describe('starting a race', () => {
  it('says what it sets aside and starts from what the person saw', async () => {
    api.startRace.mockResolvedValue(raceView({ state: 'requested' }))
    renderPanel(loopWith())
    expect(button('Try competing approaches')).toHaveAccessibleDescription(
      /Holds 2 × \$1\.00 and 2 × 12m.*Uses 2 iterations/
    )
    fireEvent.click(button('Try competing approaches'))
    await waitFor(() =>
      expect(api.startRace).toHaveBeenCalledWith({
        loopId: 'loop-1',
        purpose: 'apply',
        expectedRevision: revisions
      })
    )
  })

  it.each<[string, LoopSnapshot, string]>([
    [
      'a decision is open',
      loopWith({ ownerDecisions: { pending: pendingRestore } }),
      'Answer the pending decision first.'
    ],
    [
      'an approved change is being applied',
      loopWith({
        ownerDecisions: {
          last: { id: 'decision-1', kind: 'restore', state: 'approved', at: 2_000 }
        }
      }),
      'An approved change is being applied.'
    ],
    [
      'the workers have no cost of their own',
      loopWith({}, { caps: { maxCostUsd: 5 }, race: raceOf(2, { workerCostUsd: null }) }),
      'This loop has a cost cap. Set the cost per worker.'
    ],
    [
      'the host does not say which version of the loop it shows',
      loopWith({ revisions: undefined }),
      "This host's Quirky version doesn't support this action. Update Quirky on the host."
    ]
  ])('is not offered while %s', (_name, loop, why) => {
    renderPanel(loop)
    expect(button('Try competing approaches')).toBeDisabled()
    expect(button('Try competing approaches')).toHaveAccessibleDescription(why)
  })

  it('shows why the host refused, and offers nothing for a loop without races', async () => {
    const refusal: RaceRefusal = { code: 'submodules', detail: 'vendor/lib' }
    api.startRace.mockRejectedValue(new Error(raceRefusalText(refusal)))
    renderPanel(loopWith())
    fireEvent.click(button('Try competing approaches'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Files in submodules can't be saved, so Quirky can't copy them to the workers: vendor/lib"
    )
    cleanup()
    renderPanel(loopWith({}, { race: undefined }))
    expect(document.body).toHaveTextContent('')
  })

  it.each<[string, () => void, readonly string[], string]>([
    ['a host without races', () => undefined, ['loops.v1'], 'Update Quirky on this host'],
    [
      'a workspace over SSH',
      () => {
        mocks.hostId.current = 'ssh:box'
      },
      RACING,
      'only run on the host that has the workspace'
    ],
    [
      'a folder workspace',
      () => {
        mocks.state.repos = [{ id: 'repo', kind: 'folder' }]
      },
      RACING,
      'in a folder workspace'
    ]
  ])('names the reason on %s and asks it nothing', (_name, arrange, capabilities, why) => {
    arrange()
    renderPanel(loopWith(), capabilities)
    expect(document.body).toHaveTextContent(why)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(api.races).not.toHaveBeenCalled()
  })
})

describe('what a race shows', () => {
  it('compares each result with the start by what the host measured', async () => {
    await openWith(
      raceView({
        start: { checkpoint: 1, measured: checkedMeasurement('failed') },
        workers: [
          raceWorker(1, { measured: checkedMeasurement('passed'), standing: 'frontier' }),
          raceWorker(2, { measured: checkedMeasurement('unavailable') }),
          raceWorker(3, { state: 'duplicate', duplicateOf: 1, candidate: 4 }),
          raceWorker(4, { state: 'unchanged', candidate: null, reason: 'it changed nothing' })
        ]
      })
    )
    expect(worker(1)).toHaveTextContent('Parser testsFail → Pass · Better')
    expect(worker(2)).toHaveTextContent("Parser testsFail → Not measured · Can't be compared")
    expect(worker(3)).toHaveTextContent('Same files as worker 1')
    expect(worker(4)).toHaveTextContent('No changes')
  })

  it('names a broken rule, and tells it from one that nobody checked', async () => {
    const lint = (outcome: 'failed' | 'unavailable') => {
      const passed = checkedMeasurement('passed')
      return {
        ...passed,
        observations: [
          ...passed.observations,
          ...checkedMeasurement(outcome, { seq: 2, signalId: 'lint' }).observations
        ]
      }
    }
    await openWith(
      raceView({
        start: { checkpoint: 1, measured: checkedMeasurement('failed') },
        workers: [
          raceWorker(1, { measured: lint('failed'), standing: 'infeasible' }),
          raceWorker(2, { measured: lint('unavailable'), standing: 'inconclusive' })
        ]
      })
    )
    expect(worker(1)).toHaveTextContent('pnpm lint failed.')
    expect(worker(2)).toHaveTextContent("pnpm lint wasn't checked for this result.")
  })

  it('never shows an unknown cost as nothing', async () => {
    await openWith(
      raceView({
        workers: [
          raceWorker(1, { cost: { usd: null, heldUsd: 0, quality: 'unavailable' } }),
          raceWorker(2, { cost: { usd: 0.25, heldUsd: 0, quality: 'partial' } }),
          raceWorker(3, {
            state: 'reserved',
            ran: null,
            activeMs: null,
            cost: { usd: 0, heldUsd: 1, quality: 'none' }
          }),
          raceWorker(4, { cost: { usd: 0, heldUsd: 0, quality: 'partial' } })
        ],
        gain: {
          overStart: null,
          overFirst: null,
          spentUsd: null,
          elapsedMs: 120_000,
          distinct: 2,
          passing: 1
        }
      })
    )
    expect(worker(1)).toHaveTextContent('Cost not measured')
    expect(worker(2)).toHaveTextContent('Cost: At least $0.25')
    expect(worker(3)).not.toHaveTextContent('Cost')
    expect(worker(4)).toHaveTextContent('Cost not measured')
    expect(
      screen.getByText('Cost not measured · Time: 2m 00s · 1 of 2 different results usable')
    ).toBeInTheDocument()
  })

  it('leaves out numbers that were measured for an earlier goal', async () => {
    await openWith(
      raceView({
        start: { checkpoint: 1, measured: measuredNumber(200, 'ms') },
        workers: [raceWorker(1, { measured: measuredNumber(150, 'ms') }), raceWorker(2)]
      }),
      { loop: { config: loopWith({}, {}, improveObjective).config } }
    )
    expect(worker(1)).toHaveTextContent('200 ms → 150 ms · Better')
    cleanup()
    await openWith(
      raceView({
        start: { checkpoint: 1, measured: measuredNumber(200, 'ms') },
        workers: [raceWorker(1, { measured: measuredNumber(150, 'ms') }), raceWorker(2)]
      }),
      { loop: { objective: { revision: 2 } } }
    )
    expect(worker(1)).not.toHaveTextContent('Better')
    expect(screen.getByText(/The goal has changed since this race/)).toBeInTheDocument()
  })

  it('lists the copies it kept, with the reason', async () => {
    await openWith(
      ended({
        reason: RACE_REASONS['nothing-better'],
        retained: [
          { path: '/work/.race/a', reason: RACE_WORKER_UNSEEN },
          { path: '/work/.race/b', reason: 'it has a commit of its own' }
        ]
      })
    )
    const kept = within(screen.getByRole('region', { name: 'Copies Quirky kept' }))
    expect(kept.getByText('/work/.race/a')).toBeInTheDocument()
    expect(kept.getByText(/couldn't confirm that the agent stopped/)).toBeInTheDocument()
    expect(kept.getByText('it has a commit of its own')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent("The race didn't change your files.")
    expect(screen.getByText('No result was better than the start.')).toBeInTheDocument()
  })

  it('says why a worker ended in its own words, and leaves what a command printed alone', async () => {
    const ending = (lane: number, reason: string) =>
      raceWorker(lane, { state: 'failed', candidate: null, reason })
    await openWith(
      raceView({
        workers: [
          ending(1, RACE_WORKER_REASONS['time-up']),
          ending(2, `${INELIGIBLE_TEXT['turned-off']}; ${INELIGIBLE_TEXT['usage-limit']}`),
          ending(3, 'npm ERR! missing script')
        ]
      })
    )
    expect(worker(1)).toHaveTextContent('Its time was used up.')
    expect(worker(2)).toHaveTextContent('Turned off in Settings. At its usage limit')
    expect(worker(3)).toHaveTextContent('npm ERR! missing script')
  })

  it('does not guess at a state from a newer host', async () => {
    await openWith(raceView({ state: JSON.parse('"merging"'), alternatives: [] }))
    expect(screen.getByRole('status')).toHaveTextContent("doesn't know this state")
    expect(button('Stop the race')).toBeEnabled()
  })
})

describe('answering a race', () => {
  it('applies the picked result through a preview, without files that are not its own', async () => {
    const applied = ended({ revision: 9, state: 'applied', selected: 3 })
    api.answerRace.mockResolvedValue(applied)
    await openWith(raceView())
    expect(screen.getByRole('status')).toHaveTextContent('Pick one, or keep your files.')
    fireEvent.click(within(worker(2)).getByRole('button', { name: 'Preview and apply' }))
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Apply the result of worker 2' })
    )
    expect(await dialog.findByRole('checkbox', { name: /parser\.ts/ })).toBeChecked()
    expect(dialog.getByRole('checkbox', { name: /mine\.ts/ })).toBeDisabled()
    expect(
      dialog.getByText("Your changes plus this result haven't been checked together.")
    ).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Apply 1 file' }))
    expect(await dialog.findByRole('status')).toHaveTextContent('Applied the result of worker 2.')
    expect(api.previewRestore).toHaveBeenCalledWith('loop-1', 3)
    expect(api.answerRace).toHaveBeenCalledWith({
      loopId: 'loop-1',
      raceId: 'race-1',
      revision: 7,
      answer: { kind: 'apply', checkpoint: 3, token: 'token-1', paths: ['src/parser.ts'] }
    })
  })

  it('says that nothing was applied when files changed again', async () => {
    api.answerRace.mockResolvedValue(raceView({ revision: 8, state: 'conflict' }))
    await openWith(raceView({ state: 'conflict' }))
    fireEvent.click(within(worker(1)).getByRole('button', { name: 'Preview and apply' }))
    const dialog = within(await screen.findByRole('dialog'))
    api.races.mockResolvedValue([raceView({ revision: 8, state: 'conflict' })])
    fireEvent.click(await dialog.findByRole('button', { name: 'Apply 1 file' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('nothing was applied')
    // the next try answers the race as it is now
    fireEvent.click(dialog.getByRole('button', { name: 'Preview again' }))
    fireEvent.click(await dialog.findByRole('button', { name: 'Apply 1 file' }))
    await waitFor(() =>
      expect(api.answerRace).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 8 }))
    )
  })

  it('keeps the files, and asks for a pause before a result can be applied', async () => {
    api.answerRace.mockResolvedValue(ended({}))
    await openWith(raceView(), { loop: { state: 'running' } })
    expect(within(worker(1)).getByRole('button', { name: 'Preview and apply' })).toBeDisabled()
    expect(screen.getByText('Pause the loop first.')).toBeInTheDocument()
    fireEvent.click(button('Keep my files'))
    await waitFor(() =>
      expect(api.answerRace).toHaveBeenCalledWith({
        loopId: 'loop-1',
        raceId: 'race-1',
        revision: 7,
        answer: { kind: 'keep-current' }
      })
    )
  })

  it('checks saved results only when an interrupted race left some', async () => {
    const interrupted = raceView({
      state: 'interrupted',
      reason: RACE_REASONS.restarted,
      alternatives: [],
      start: { checkpoint: 1, measured: checkedMeasurement('failed') },
      workers: [raceWorker(1, { state: 'submitted' }), raceWorker(2, { state: 'cancelled' })]
    })
    api.answerRace.mockResolvedValue(raceView({ state: 'checking' }))
    await openWith(interrupted)
    expect(screen.getByText('Quirky restarted during the race.')).toBeInTheDocument()
    fireEvent.click(button('Check saved results'))
    await waitFor(() =>
      expect(api.answerRace).toHaveBeenCalledWith(
        expect.objectContaining({ answer: { kind: 'check-saved' } })
      )
    )
    cleanup()
    await openWith({ ...interrupted, workers: [raceWorker(1, { state: 'cancelled' })] })
    expect(screen.queryByRole('button', { name: 'Check saved results' })).not.toBeInTheDocument()
  })

  it('stops a race that runs, and offers no result of it yet', async () => {
    api.answerRace.mockResolvedValue(ended({ state: 'cancelled' }))
    await openWith(
      raceView({
        state: 'running',
        alternatives: [],
        workers: [
          raceWorker(1, { state: 'sent' }),
          raceWorker(2, { state: 'launching' }),
          raceWorker(3)
        ]
      })
    )
    expect(screen.getByRole('status')).toHaveTextContent('2 working')
    expect(screen.queryByRole('button', { name: 'Preview and apply' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try competing approaches' })).toBeNull()
    fireEvent.click(button('Stop the race'))
    await waitFor(() =>
      expect(api.answerRace).toHaveBeenCalledWith(
        expect.objectContaining({ answer: { kind: 'cancel' } })
      )
    )
  })
})

describe('after a race', () => {
  const applied = ended({ state: 'applied', selected: 2, alternatives: [3] })

  it('exports the other result and can not apply it any more', async () => {
    api.exportCheckpoint.mockResolvedValue({ path: '/exports/3', missing: ['out/big.bin'] })
    await openWith(applied)
    expect(within(worker(1)).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText('Other results can be exported, not applied.')).toBeInTheDocument()
    fireEvent.click(within(worker(2)).getByRole('button', { name: 'Export' }))
    expect(
      await screen.findByText('Exported to /exports/3 Not saved with it: out/big.bin.')
    ).toBeInTheDocument()
    expect(api.exportCheckpoint).toHaveBeenCalledWith('loop-1', 3)
  })

  it('exports a better result that could not be applied, and says why it was not', async () => {
    await openWith(ended({ reason: RACE_REASONS['better-not-writable'], saved: [2] }))
    expect(screen.getByText(/can't write its files into your workspace/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preview and apply' })).not.toBeInTheDocument()
    expect(within(worker(2)).queryByRole('button')).not.toBeInTheDocument()
    expect(within(worker(1)).getByRole('button', { name: 'Export' })).toBeEnabled()
  })

  it('repeats a race one at a time, once', async () => {
    api.startRace.mockResolvedValue(raceView({ state: 'requested', purpose: 'compare' }))
    await openWith(applied)
    fireEvent.click(button('Compare with one at a time'))
    await waitFor(() =>
      expect(api.startRace).toHaveBeenCalledWith({
        loopId: 'loop-1',
        purpose: 'compare',
        compareWith: 'race-1',
        waves: 2,
        expectedRevision: revisions
      })
    )
    cleanup()
    const comparison = ended({
      id: 'race-2',
      purpose: 'compare',
      compareWith: 'race-1',
      config: raceOf(2, { waves: 2 }),
      state: 'compared',
      modes: { verdict: 'inconclusive', doubts: ['cost-unknown'] }
    })
    await openWith(comparison, { earlier: [applied] })
    expect(screen.getByText(/There isn't enough evidence to tell/)).toBeInTheDocument()
    expect(screen.getByText('Not all of their cost was measured.')).toBeInTheDocument()
    fireEvent.click(button('Earlier races'))
    expect(await screen.findByRole('region', { name: 'Race' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Compare with/ })).not.toBeInTheDocument()
  })

  it('has nothing to compare when the race never judged its results', async () => {
    await openWith(ended({ state: 'cancelled', selectionReason: null }))
    expect(screen.queryByRole('button', { name: /^Compare with/ })).not.toBeInTheDocument()
  })
})

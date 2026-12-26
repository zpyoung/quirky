// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  completeObjective,
  makeAdaptiveLoop,
  makeExplanation,
  rubricExplanation,
  rubricObjective
} from '../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { IterationDetail, LoopsApi } from '../../../shared/fork-loops/api'
import type { LoopAgentsSummary } from '../../../shared/fork-loops/loop-agent-report'
import type { IterationSummary, LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { getAgentLabel } from '@/lib/agent-catalog'
import { createHandoff, resolveHandoffPolicy } from '../../../packages/plugin-sdk/handoff'
import { HANDOFF_INTERRUPTED_WRITE } from '../../../packages/plugin-sdk/handoff-fixtures'
import { assessProgress, type RefereeRecord } from '../../../packages/plugin-sdk/referee'
import { REFEREE_FIXTURES } from '../../../packages/plugin-sdk/referee-fixtures'
import { LoopRail } from './LoopRail'
import { LoopStatusStrip } from './use-terminal-pane-loop-rail'

const HANDOFF_INTERRUPTED = {
  request: HANDOFF_INTERRUPTED_WRITE.request,
  policy: {
    requested: 'continue',
    session: 'lost',
    host: {
      freshSession: true,
      continueSession: true,
      workspace: 'shared',
      memory: 'unverified'
    }
  }
} as const

const [STALLED] = REFEREE_FIXTURES.flatMap(({ expected, input }) =>
  expected.reason === 'approach_repeated' ? [input] : []
)
const PANE_KEY = 'tab-1:leaf-1'
const initialState = useAppStore.getInitialState()

function iteration(overrides: Partial<IterationSummary> & { n: number }): IterationSummary {
  return {
    attempt: 0,
    startedAt: 1_000,
    endedAt: 66_000,
    endReason: 'settled',
    checkPass: true,
    evaluatorVerdict: null,
    added: 12,
    removed: 3,
    costUsd: null,
    ...overrides
  }
}

function iterationDetail(overrides: Partial<IterationDetail> & { n: number }): IterationDetail {
  return {
    attempt: 0,
    startedAt: 1_000,
    endedAt: 66_000,
    endReason: 'settled',
    check: {
      ran: true,
      pass: false,
      exitCode: 1,
      timedOut: false,
      stdoutTail: 'running 12 tests',
      stderrTail: 'FAIL parser.test.ts',
      durationMs: 900
    },
    evaluator: { verdict: 'not-met', reason: 'The parser still drops trailing commas.' },
    diff: { added: 12, removed: 3, files: ['parser.ts'] },
    treeBefore: null,
    treeAfter: null,
    costUsd: null,
    markers: [],
    protectedPathHits: [],
    checkpointCommit: null,
    outputTail: 'agent edited parser.ts',
    ...overrides
  }
}

function makeLoop(overrides: Partial<LoopSnapshot> = {}): LoopSnapshot {
  return {
    id: 'loop-1',
    worktreeId: 'wt-1',
    name: 'Fix the flaky tests',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'keep going' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: {},
      caps: { maxIterations: 10 },
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    },
    state: 'running',
    tab: { tabId: 'tab-1', paneKey: PANE_KEY },
    iterationsCompleted: 4,
    currentIteration: { n: 5, startedAt: 70_000, phase: 'working' },
    detached: false,
    skippedTicks: 0,
    activeMs: 120_000,
    recentIterations: [iteration({ n: 4 })],
    ...overrides
  }
}

function installApi(): { [K in keyof LoopsApi]: ReturnType<typeof vi.fn> } {
  const api = {
    create: vi.fn(),
    list: vi.fn(),
    get: vi.fn(async () => makeLoop()),
    pause: vi.fn(async () => makeLoop({ state: 'paused' })),
    resume: vi.fn(async () => makeLoop()),
    stop: vi.fn(async () => makeLoop({ state: 'stopped' })),
    steer: vi.fn(async () => makeLoop()),
    edit: vi.fn(async () => makeLoop()),
    queue: vi.fn(),
    bindTab: vi.fn(),
    detach: vi.fn(),
    openTab: vi.fn(),
    iterations: vi.fn(async () => []),
    onChanged: vi.fn(() => () => {})
  }
  Object.defineProperty(window, 'api', { configurable: true, value: { loops: api } })
  return api
}

function seed(loop: LoopSnapshot): void {
  act(() => {
    useAppStore.getState().applyLoopSnapshot(loop)
  })
}

const codexTookOver: LoopAgentsSummary = {
  level: 'other-agents',
  builder: { member: 'codex', agent: 'codex', model: null, isMain: false, sinceIteration: 5 },
  changesUsed: 1,
  maxChanges: 4,
  changing: null,
  next: null,
  lastChange: null,
  openFindings: 0
}

let previousApi: unknown

beforeEach(() => {
  previousApi = window.api
  useAppStore.setState(initialState, true)
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
  Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
})

describe('LoopRail', () => {
  it('renders nothing for a pane that is not bound to a loop', () => {
    installApi()
    seed(makeLoop())

    const { container } = render(<LoopRail paneKey="tab-9:leaf-9" />)

    expect(container).toBeEmptyDOMElement()
  })

  it('explains the pause of a loop with a goal without an old done check or raw evaluator text', () => {
    installApi()
    seed(
      makeAdaptiveLoop(completeObjective, null, {
        tab: { tabId: 'tab-1', paneKey: PANE_KEY },
        state: 'paused',
        pauseReason: 'measurement-unavailable',
        pauseDetail: 'The judge saw GITHUB_TOKEN=abc123xyz',
        recentIterations: [iteration({ n: 4, checkPass: true })]
      })
    )
    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.getByText('Why it paused')).toBeInTheDocument()
    expect(screen.getByText(/^The judge saw/)).toBeInTheDocument()
    expect(screen.queryByText(/abc123xyz/)).not.toBeInTheDocument()
    expect(screen.queryByText('Passed in iteration 4')).not.toBeInTheDocument()
  })

  it('says what a person has to do for a rubric, and never shows its code', () => {
    installApi()
    const detail =
      '0 of 1 required signals pass; missing tests unavailable (person_needed:assessors_disagree)'
    seed(
      makeAdaptiveLoop(completeObjective, makeExplanation({ detail }), {
        tab: { tabId: 'tab-1', paneKey: PANE_KEY },
        state: 'paused',
        pauseReason: 'measurement-unavailable',
        pauseDetail: detail
      })
    )
    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.getByText(/^The judge gave different answers/)).toBeInTheDocument()
    expect(screen.getByText(/^0 of 1 required .*The judge gave different/)).toBeInTheDocument()
    expect(screen.queryByText(/person_needed/)).not.toBeInTheDocument()
  })

  it('says why a judge kept the goal open, by the names people gave their checks', () => {
    installApi()
    const explanation = rubricExplanation('unavailable', 'assessor_unsure')
    seed(
      makeAdaptiveLoop(rubricObjective, explanation, {
        tab: { tabId: 'tab-1', paneKey: PANE_KEY },
        state: 'paused',
        pauseReason: 'measurement-unavailable',
        pauseDetail: explanation.detail
      })
    )
    render(<LoopRail paneKey={PANE_KEY} />)

    expect(
      screen.getAllByText(/missing Greeting: couldn't be measured \(The judge wasn't sure\.\)$/)
    ).toHaveLength(2)
    expect(screen.queryByText(/assessor_unsure|rubric-1/)).not.toBeInTheDocument()
  })

  it.each([
    ['agent-did-not-stop', /^Quirky couldn't confirm that the old agent stopped\./],
    ['own-agent-did-not-start', /^The loop's own agent didn't start\./]
  ])('explains %s on a loop that lost its goal', (pauseDetail, text) => {
    installApi()
    seed(makeLoop({ state: 'paused', pauseReason: 'ask-before-next', pauseDetail }))
    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByText(pauseDetail)).not.toBeInTheDocument()
  })

  it('says that a race needs an answer, not that the loop waits for a go-ahead', () => {
    installApi()
    seed(
      makeAdaptiveLoop(completeObjective, null, {
        tab: { tabId: 'tab-1', paneKey: PANE_KEY },
        state: 'paused',
        pauseReason: 'ask-before-next',
        race: {
          id: 'race-1',
          revision: 1,
          state: 'needs-choice',
          workers: { total: 2, working: 0 }
        }
      })
    )
    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.getByText('The last race needs your answer')).toBeInTheDocument()
    expect(screen.queryByText('Waiting for your go-ahead')).not.toBeInTheDocument()
  })

  it('drops what came of a decision once the loop has gone on past it', () => {
    installApi()
    const answered = makeAdaptiveLoop(completeObjective, null, {
      tab: { tabId: 'tab-1', paneKey: PANE_KEY },
      state: 'paused',
      pauseReason: 'user',
      recentIterations: [iteration({ n: 4, startedAt: 1_000 })],
      ownerDecisions: { last: { id: 'd', kind: 'restore', state: 'declined', at: 2_000 } }
    })
    const kept = 'Kept the current work. Resume when you are ready.'
    seed(answered)
    render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText(kept)).toBeInTheDocument()

    act(() => seed({ ...answered, recentIterations: [iteration({ n: 5, startedAt: 3_000 })] }))
    expect(screen.queryByText(kept)).not.toBeInTheDocument()
  })

  it("shows each iteration's result for the goal and hides a secret in the agent's question", async () => {
    const api = installApi()
    const unmet = [{ kind: 'signal' as const, id: 'check-1', status: 'failed' as const }]
    api.iterations.mockResolvedValue([
      iterationDetail({
        n: 4,
        adaptive: {
          observations: [],
          decision: { at: 1, explanation: makeExplanation({ unmet }) }
        }
      })
    ])
    seed(
      makeAdaptiveLoop(completeObjective, makeExplanation({ unmet }), {
        tab: { tabId: 'tab-1', paneKey: PANE_KEY },
        state: 'paused',
        pauseReason: 'agent-decide',
        pendingQuestion: { kind: 'decide', text: 'Use GITHUB_TOKEN=abc123xyz?' },
        recentIterations: [iteration({ n: 3 }), iteration({ n: 4 })]
      })
    )
    render(<LoopRail paneKey={PANE_KEY} />)

    expect(await screen.findByRole('button', { name: 'Iteration 4 · Not yet' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Iteration 3 · Result unknown' })).toBeInTheDocument()
    expect(screen.queryByText(/abc123xyz/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Iteration 4 · Not yet' }))
    expect(screen.getByRole('region', { name: 'Iteration 4' })).toHaveFocus()
  })

  it('shows the loop name, status, and iteration progress against the cap', () => {
    installApi()
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.getByText('Fix the flaky tests')).toBeInTheDocument()
    expect(screen.getByText('Running')).toBeInTheDocument()
    expect(screen.getByText('Iteration 5 of 10')).toBeInTheDocument()
  })

  it('reads unverifiable instead of running while the host is unreachable', () => {
    installApi()
    seed(makeLoop({ unverifiableSince: 90_000 }))

    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.getByText('Unverifiable')).toBeInTheDocument()
    expect(screen.queryByText('Running')).not.toBeInTheDocument()
    expect(screen.getByText(/host is unreachable/)).toBeInTheDocument()
  })

  it('shows how many wall-clock ticks were skipped, and nothing when none were', () => {
    installApi()
    seed(makeLoop({ skippedTicks: 3 }))

    const { rerender } = render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText('3 ticks skipped')).toBeInTheDocument()

    seed(makeLoop({ skippedTicks: 1 }))
    rerender(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText('1 tick skipped')).toBeInTheDocument()

    seed(makeLoop({ skippedTicks: 0 }))
    rerender(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.queryByText(/skipped/)).not.toBeInTheDocument()
  })

  it('pauses after the current iteration', async () => {
    const api = installApi()
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    })

    expect(api.pause).toHaveBeenCalledWith('loop-1', 'after-iteration')
  })

  it('lets Edit change the prompt, pacing, done signal, and options, not only name and caps', async () => {
    const api = installApi()
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Prompt')).toHaveValue('keep going')
    expect(screen.getByText('Pacing')).toBeInTheDocument()
    expect(screen.getByText('Session')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    expect(screen.getByLabelText('Done check command')).toBeInTheDocument()
    expect(screen.getByLabelText('Protected paths')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'ship it' } })
    fireEvent.change(screen.getByLabelText('Done check command'), {
      target: { value: 'pnpm test' }
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask before each new iteration' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })

    expect(api.edit).toHaveBeenCalledWith('loop-1', {
      promptSource: { kind: 'repeat', body: 'ship it' },
      done: { check: { command: 'pnpm test', timeoutSeconds: 300, runWhen: 'every-iteration' } },
      askBeforeNext: true
    })
  })

  it('offers both stop modes and sends the chosen one', async () => {
    const api = installApi()
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(screen.getByRole('button', { name: 'After this iteration' })).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Now' }))
    })

    expect(api.stop).toHaveBeenCalledWith('loop-1', 'now')
  })

  it('sends a steering note', async () => {
    const api = installApi()
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    fireEvent.click(screen.getByRole('button', { name: 'Steer…' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Steering note' }), {
      target: { value: 'focus on the parser' }
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    })

    expect(api.steer).toHaveBeenCalledWith('loop-1', 'focus on the parser')
  })

  it('shows the pending decision text without a Resume, since the user answers in the terminal', () => {
    const api = installApi()
    seed(
      makeLoop({
        state: 'needs-you',
        pauseReason: 'agent-decide',
        pendingQuestion: { kind: 'decide', text: 'Use the old parser or rewrite it?' }
      })
    )

    render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText('Use the old parser or rewrite it?')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument()
    expect(api.resume).not.toHaveBeenCalled()
  })

  it('offers no Resume for a needs-you loop without a pending question', () => {
    installApi()
    seed(makeLoop({ state: 'needs-you', pauseReason: 'agent-blocked' }))

    render(<LoopRail paneKey={PANE_KEY} />)

    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument()
  })

  it('opens the attempt that was clicked when an iteration was retried after a crash', () => {
    installApi()
    seed(
      makeLoop({
        recentIterations: [
          iteration({ n: 4, attempt: 0, endReason: 'crashed', checkPass: false }),
          iteration({ n: 4, attempt: 1, endReason: 'settled', checkPass: true })
        ]
      })
    )

    render(<LoopRail paneKey={PANE_KEY} />)
    const rows = screen.getAllByRole('button', { name: /Iteration 4/ })
    expect(rows).toHaveLength(2)
    fireEvent.click(rows[0])

    expect(screen.getByText('Check passed')).toBeInTheDocument()
    expect(screen.queryByText('Check failed')).not.toBeInTheDocument()
  })

  it('opens an iteration row into its detail with the check result and diff counts', () => {
    installApi()
    seed(
      makeLoop({ recentIterations: [iteration({ n: 4, checkPass: false, added: 12, removed: 3 })] })
    )

    render(<LoopRail paneKey={PANE_KEY} />)
    fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))

    expect(screen.getByText('Check failed')).toBeInTheDocument()
    expect(screen.getByText('12 added')).toBeInTheDocument()
    expect(screen.getByText('3 removed')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: /Iteration 4/ })).toBeInTheDocument()
  })

  it('fetches the loop iterations when a row opens and shows check output, verdict, and agent output', async () => {
    const api = installApi()
    api.iterations.mockResolvedValue([iterationDetail({ n: 3 }), iterationDetail({ n: 4 })])
    seed(makeLoop({ recentIterations: [iteration({ n: 4, checkPass: false })] }))

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))
    })

    expect(api.iterations).toHaveBeenCalledWith('loop-1')
    expect(screen.getByText('running 12 tests')).toBeInTheDocument()
    expect(screen.getByText('FAIL parser.test.ts')).toBeInTheDocument()
    expect(screen.getByText('The parser still drops trailing commas.')).toBeInTheDocument()
    expect(screen.getByText('agent edited parser.ts')).toBeInTheDocument()
  })

  it('says what the session inherited and which isolation was missing', async () => {
    const api = installApi()
    const { policy, request } = HANDOFF_INTERRUPTED
    const handoff = createHandoff({ ...request, resolution: resolveHandoffPolicy(policy) })
    if (handoff.status !== 'ready') {
      throw new Error(handoff.reason)
    }
    api.iterations.mockResolvedValue([iterationDetail({ n: 4, handoff: handoff.manifest })])
    seed(makeLoop({ recentIterations: [iteration({ n: 4 })] }))

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))
    })

    expect(
      screen.getByText('Verified results and notes (set to: The same conversation)')
    ).toBeInTheDocument()
    expect(screen.getByText(/worked in the same folder/)).toBeInTheDocument()
    expect(screen.getByText(/could not check what the agent remembers/)).toBeInTheDocument()
    expect(screen.getByText(/an earlier attempt was cut off/)).toBeInTheDocument()
  })

  it('says which exact copies an iteration went without, whatever the loop names now', async () => {
    const api = installApi()
    const { policy, request } = HANDOFF_INTERRUPTED
    const handoff = createHandoff({ ...request, resolution: resolveHandoffPolicy(policy) })
    if (handoff.status !== 'ready') {
      throw new Error(handoff.reason)
    }
    const { manifest } = handoff
    const withheld = [
      { id: 'resource-1', reason: 'expired' },
      { id: 'resource-2', reason: 'policy' },
      { id: 'resource-3', reason: 'not_for_workers' },
      { id: 'notes', reason: 'policy' }
    ]
    api.iterations.mockResolvedValue([
      iterationDetail({ n: 4, handoff: { ...manifest, audit: { ...manifest.audit, withheld } } })
    ])
    seed(makeLoop({ recentIterations: [iteration({ n: 4 })] }))

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))
    })

    expect(screen.getAllByText(/was left out/).map(({ textContent }) => textContent)).toEqual([
      'Exact copy 2 was left out because it had expired.',
      'Exact copy 3 was left out because this policy passes required copies only.',
      'Exact copy 4 was left out (not for workers).'
    ])
  })

  it('says what was advised, what the loop did about it and how it turned out', async () => {
    const api = installApi()
    const recommendation = assessProgress(STALLED)
    const referee: RefereeRecord = {
      version: 1,
      policyRevision: 1,
      at: STALLED.at,
      basis: { subject: STALLED.subject, objective: STALLED.objective, attempt: '3' },
      mode: 'advise',
      source: 'rules',
      recommendation,
      veto: { reason: 'advisory_only', subject: null },
      effective: null,
      cost: { ms: 0, usd: 0 },
      outcome: { attempt: '4', progress: 'none' }
    }
    api.iterations.mockResolvedValue([iterationDetail({ n: 4, referee })])
    seed(makeLoop({ recentIterations: [iteration({ n: 4 })] }))

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))
    })

    expect(
      screen.getByText(
        'Start again in a new session: the same approach keeps ending in the same failure.'
      )
    ).toBeInTheDocument()
    expect(screen.getByText('Nothing changed: this loop only shows advice.')).toBeInTheDocument()
    expect(screen.getByText('Next iteration: no gain')).toBeInTheDocument()
  })

  it('shows the attempt that was opened, not another attempt of the same iteration', async () => {
    const api = installApi()
    api.iterations.mockResolvedValue([
      iterationDetail({ n: 4, attempt: 0, outputTail: 'crashed attempt output' }),
      iterationDetail({ n: 4, attempt: 1, outputTail: 'retry attempt output' })
    ])
    seed(
      makeLoop({
        recentIterations: [
          iteration({ n: 4, attempt: 0, endReason: 'crashed' }),
          iteration({ n: 4, attempt: 1 })
        ]
      })
    )

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Iteration 4/ })[0])
    })

    expect(screen.getByText('retry attempt output')).toBeInTheDocument()
    expect(screen.queryByText('crashed attempt output')).not.toBeInTheDocument()
  })

  it('shows a loading state until the iterations arrive', async () => {
    const api = installApi()
    let resolve: (value: IterationDetail[]) => void = () => {}
    api.iterations.mockReturnValue(new Promise<IterationDetail[]>((r) => (resolve = r)))
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))
    })
    expect(screen.getByText('Loading output…')).toBeInTheDocument()

    await act(async () => {
      resolve([iterationDetail({ n: 4 })])
    })
    expect(screen.queryByText('Loading output…')).not.toBeInTheDocument()
    expect(screen.getByText('agent edited parser.ts')).toBeInTheDocument()
  })

  it('shows an error state when the iterations fetch fails', async () => {
    const api = installApi()
    api.iterations.mockRejectedValue(new Error('boom'))
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Iteration 4/ }))
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not load the output for this iteration.'
    )
    expect(screen.queryByText('Loading output…')).not.toBeInTheDocument()
  })

  it('shows a configured cost cap before any cost is measured, then the spend against it', () => {
    installApi()
    const config = { ...makeLoop().config, caps: { maxIterations: 10, maxCostUsd: 5 } }
    seed(makeLoop({ config }))

    const { rerender } = render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText('Cost')).toBeInTheDocument()
    expect(screen.getByText('\u2014 of $5.00')).toBeInTheDocument()

    seed(makeLoop({ costUsd: 1.5, config }))
    rerender(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText('$1.50 of $5.00')).toBeInTheDocument()
  })

  it('omits the cost meter when no cost cap is set and no cost was reported', () => {
    installApi()
    seed(makeLoop())

    render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.queryByText('Cost')).not.toBeInTheDocument()
  })

  it('says cost is unavailable when the loop paused for lack of usage data', () => {
    installApi()
    seed(
      makeLoop({
        state: 'paused',
        pauseReason: 'cap-cost',
        pauseDetail: 'usage-unavailable',
        currentIteration: undefined,
        config: { ...makeLoop().config, caps: { maxIterations: 10, maxCostUsd: 5 } }
      })
    )

    render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.getByText('Cost unavailable')).toBeInTheDocument()
  })

  it('resumes a loop paused at its iteration cap with the chosen number of extra iterations', async () => {
    const api = installApi()
    seed(makeLoop({ state: 'paused', pauseReason: 'cap-iterations', currentIteration: undefined }))

    render(<LoopRail paneKey={PANE_KEY} />)
    const input = screen.getByRole('textbox', { name: 'Iterations to add' })
    expect(input).toHaveValue('5')
    fireEvent.change(input, { target: { value: '8' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    })

    expect(api.resume).toHaveBeenCalledWith('loop-1', { addIterations: 8 })
  })

  it('offers no plain Resume at an exhausted cost cap, only the way to raise it', async () => {
    const api = installApi()
    seed(
      makeAdaptiveLoop(
        completeObjective,
        null,
        {
          state: 'paused',
          pauseReason: 'cap-cost',
          costUsd: 5,
          currentIteration: undefined,
          worktreeId: 'wt-1',
          tab: { tabId: 'tab-1', paneKey: PANE_KEY }
        },
        { config: { caps: { maxIterations: 10, maxCostUsd: 5 } } }
      )
    )

    render(<LoopRail paneKey={PANE_KEY} />)
    const resume = screen.getByRole('button', { name: 'Resume' })
    expect(resume).toBeDisabled()
    expect(screen.getByText('Raise the limit to continue, or stop the loop.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled()
    await act(async () => {
      fireEvent.click(resume)
    })
    expect(api.resume).not.toHaveBeenCalled()
  })

  it('keeps a plain Resume for other pause reasons', async () => {
    const api = installApi()
    seed(makeLoop({ state: 'paused', pauseReason: 'user', currentIteration: undefined }))

    render(<LoopRail paneKey={PANE_KEY} />)
    expect(screen.queryByRole('textbox', { name: 'Iterations to add' })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    })

    expect(api.resume).toHaveBeenCalledWith('loop-1')
  })
})

describe('LoopStatusStrip', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the iteration, agent, session policy, and elapsed time of the current iteration', () => {
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    seed(makeLoop({ currentIteration: { n: 5, startedAt: 120_000, phase: 'working' } }))

    render(<LoopStatusStrip paneKey={PANE_KEY} />)

    expect(screen.getByRole('status', { name: 'Loop status' })).toHaveTextContent(
      `Iteration 5 · ${getAgentLabel('claude')} · fresh session · 3m 00s`
    )
  })

  it('names the agent that works now, not the one the loop started with', () => {
    seed(makeLoop({ agents: codexTookOver }))
    render(
      <>
        <LoopStatusStrip paneKey={PANE_KEY} />
        <LoopRail paneKey={PANE_KEY} />
      </>
    )
    expect(screen.getByRole('status', { name: 'Loop status' })).toHaveTextContent('Codex')
    expect(screen.getByText('Until done · codex')).toBeInTheDocument()
  })

  it('reads unverifiable and freezes the elapsed time while the host is unreachable', () => {
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    seed(
      makeLoop({
        currentIteration: { n: 5, startedAt: 120_000, phase: 'working' },
        unverifiableSince: 180_000
      })
    )

    render(<LoopStatusStrip paneKey={PANE_KEY} />)
    const strip = screen.getByRole('status', { name: 'Loop status' })
    expect(strip).toHaveTextContent(
      `Iteration 5 · Unverifiable · ${getAgentLabel('claude')} · fresh session · 1m 00s`
    )

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(strip).toHaveTextContent('1m 00s')
  })

  it('renders nothing for a pane that is not bound to a loop', () => {
    seed(makeLoop())

    const { container } = render(<LoopStatusStrip paneKey="tab-9:leaf-9" />)

    expect(container).toBeEmptyDOMElement()
  })
})

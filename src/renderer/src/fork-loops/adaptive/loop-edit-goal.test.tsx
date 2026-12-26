// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  raceOf
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopRubric } from '../../../../shared/fork-loops/loop-rubric'
import { tradeoffObjective } from '../../../../shared/fork-loops/loop-result-comparison.test-fixture'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../../../shared/fork-loops/loop-tradeoff-setup'
import type {
  LoopConfig,
  LoopEditPatch,
  LoopSnapshot
} from '../../../../shared/fork-loops/loop-types'
import { LoopEditForm } from '../LoopEditForm'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: { repos: [] }) => unknown) => selector({ repos: [] })
}))

vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: ({ ariaLabel }: { ariaLabel: string }) => <button type="button" aria-label={ariaLabel} />
}))

vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => mocks.capabilities,
  subscribeLocalRuntimeCapabilityObservation: () => () => undefined
}))

const mocks = vi.hoisted(() => ({
  capabilities: [
    'loops.races.v1',
    'loops.v1',
    'loops.adaptive.v1',
    'loops.budget.v1',
    'loops.rubric.v1',
    'loops.checkpoints.v1',
    'loops.tradeoffs.v1'
  ]
}))

const goalWithMore: Partial<LoopConfig> = {
  adaptive: {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      ...improveObjective,
      metric: { ...improveObjective.metric, label: 'Parse time', timeoutSeconds: 45 }
    },
    constraints: [
      {
        id: 'memory',
        probe: {
          kind: 'metric',
          command: 'node memory.mjs',
          timeoutSeconds: 30,
          unit: 'MB',
          bounds: { max: 512 }
        }
      }
    ]
  },
  budget: { maxResets: 2 }
}

function editForm(
  loop: LoopSnapshot,
  onSave: (patch: LoopEditPatch) => void,
  live = loop
): React.JSX.Element {
  return (
    <TooltipProvider>
      <LoopEditForm
        loop={loop}
        busy={false}
        onSave={(patchOver) => onSave(patchOver(live))}
        onCancel={vi.fn()}
      />
    </TooltipProvider>
  )
}

function renderForm(loop: LoopSnapshot): ReturnType<typeof vi.fn> {
  const onSave = vi.fn()
  render(editForm(loop, onSave))
  return onSave
}

const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
}

const type = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
const openAdvanced = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
}
const [time] = tradeoffObjective.tradeoffs?.metrics ?? []

afterEach(cleanup)

describe('editing the trade-offs of a loop', () => {
  const explored = { ...TRADEOFF_CHECKPOINT_POLICY, explorationIterations: 7 }
  const hidden = { ...time, field: 'total.seconds', confirmReadings: 3, limit: 60 }
  const gitWorktree = { worktreeId: 'repo::/work' }
  const trading = (overrides: Partial<LoopSnapshot> = gitWorktree): LoopSnapshot =>
    makeAdaptiveLoop(
      { ...tradeoffObjective, tradeoffs: { metrics: [hidden], order: ['time', 'metric'] } },
      null,
      overrides,
      { config: { checkpoints: explored } }
    )

  it('keeps what the form can not show, and the stored policy, when another field changes', () => {
    const onSave = renderForm(trading())
    type('Target (optional)', '95')
    save()
    expect(onSave.mock.calls[0][0]).toEqual({
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          ...tradeoffObjective,
          target: 95,
          tradeoffs: { metrics: [hidden], order: ['time', 'metric'] }
        }
      }
    })
  })

  it('adds a number, the order that picks a result, and the policy that keeps results', () => {
    const onSave = renderForm(makeAdaptiveLoop(improveObjective, null, gitWorktree))
    openAdvanced()
    fireEvent.click(screen.getByRole('button', { name: 'Add a number' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    const row = within(screen.getByRole('group', { name: 'Number 1' }))
    const fill = (label: string, value: string): void => {
      fireEvent.change(row.getByLabelText(label), { target: { value } })
    }
    fill('Name', 'Size')
    fill('Command that prints the number', 'node size.mjs')
    fill('Unit', 'KB')
    fill('Smallest change that counts', '1')
    fill('At most (optional)', '200')
    fireEvent.click(screen.getByRole('switch', { name: 'Pick a result for me' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move Size up' }))
    save()
    expect(onSave.mock.calls[0][0]).toMatchObject({
      checkpoints: TRADEOFF_CHECKPOINT_POLICY,
      adaptive: {
        objective: {
          tradeoffs: {
            metrics: [
              {
                id: 'tradeoff-1',
                label: 'Size',
                command: 'node size.mjs',
                unit: 'KB',
                direction: 'decrease',
                minimumChange: 1,
                limit: 200
              }
            ],
            order: ['tradeoff-1', 'metric']
          }
        }
      }
    })
  })

  it('removes them and leaves the policy as it is', () => {
    const onSave = renderForm(trading())
    openAdvanced()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Duration' }))
    save()
    const { tradeoffs: _tradeoffs, ...plain } = tradeoffObjective
    expect(onSave.mock.calls[0][0]).toEqual({
      adaptive: { version: 1, evidenceScope: 'loop', objective: plain }
    })
  })

  it('asks a folder which files to keep, and changes nothing else in the policy', () => {
    const onSave = renderForm(trading({ worktreeId: 'folder:f1' }))
    openAdvanced()
    expect(screen.getByRole('alert')).toHaveTextContent(/name the files to keep/)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    type('Files to keep', 'score.txt\nout')
    save()
    expect(onSave.mock.calls[0][0]).toEqual({
      checkpoints: { ...explored, outputs: ['score.txt', 'out'] }
    })
  })
})

describe('editing the goal of a loop', () => {
  it('changes one field and keeps what the form can not show', () => {
    const onSave = renderForm(
      makeAdaptiveLoop(improveObjective, null, {}, { config: goalWithMore })
    )
    fireEvent.change(screen.getByLabelText('Target (optional)'), { target: { value: '80' } })
    save()
    expect(onSave.mock.calls[0][0]).toEqual({
      adaptive: {
        ...goalWithMore.adaptive,
        objective: { ...goalWithMore.adaptive?.objective, target: 80 }
      }
    })
  })

  it('keeps a script and a repeated command the one-per-line fields can not hold', () => {
    const [check] = completeObjective.signals
    const probe = { kind: 'command' as const, command: 'cd app\npnpm test', timeoutSeconds: 90 }
    const signals = [
      check,
      { ...check, id: 'check-2', label: 'Again', required: false },
      { ...check, id: 'check-3', probe }
    ]
    const onSave = renderForm(makeAdaptiveLoop({ ...completeObjective, signals }, null))
    fireEvent.change(screen.getByLabelText('Constraints'), { target: { value: 'pnpm lint' } })
    save()
    expect(onSave.mock.calls[0][0]).toMatchObject({
      adaptive: { objective: { signals }, constraints: [{ probe: { command: 'pnpm lint' } }] }
    })
  })

  it('edits one word of a rubric from a file and sends the rest as the file had it', () => {
    const rubric: LoopRubric = {
      rubric: {
        version: 1,
        id: 'brief',
        revision: 2,
        criteria: [
          {
            id: 'sources',
            name: 'Sources',
            role: 'scored',
            anchors: [0, 5, 10].map((score) => ({ score, observable: `Looks like ${score}` })),
            passAt: 5,
            evidence: ['diff', 'text']
          },
          {
            id: 'tone',
            name: 'Tone',
            role: 'scored',
            anchors: [0, 1].map((score) => ({ score, observable: `Sounds like ${score}` })),
            passAt: 1,
            evidence: ['text']
          }
        ],
        minimumScored: 1
      },
      requirements: 'Explain the outage',
      artifacts: [
        { id: 'changes', kind: 'diff' },
        { id: 'brief', kind: 'text', path: 'brief.md' }
      ],
      maxSamples: 3,
      pairwise: false
    }
    const [check] = completeObjective.signals
    const signal = { ...check, id: 'quality', probe: { kind: 'rubric' as const, rubric } }
    const onSave = renderForm(
      makeAdaptiveLoop({ ...completeObjective, signals: [signal] }, null, {
        worktreeId: 'repo::/work'
      })
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    const tone = screen.getByRole('group', { name: 'Criterion 2' })
    fireEvent.change(within(tone).getByLabelText('What is judged'), { target: { value: 'Voice' } })
    save()
    const [sources, voice] = rubric.rubric.criteria
    expect(onSave.mock.calls[0][0]).toHaveProperty('adaptive.objective.signals', [
      {
        ...signal,
        probe: {
          kind: 'rubric',
          rubric: {
            ...rubric,
            rubric: {
              ...rubric.rubric,
              revision: 3,
              criteria: [sources, { ...voice, name: 'Voice' }]
            }
          }
        }
      }
    ])
  })

  it('sends a screenshot rubric only to a host whose judge can see it', () => {
    const rubric: LoopRubric = {
      rubric: {
        version: 1,
        id: 'page',
        revision: 1,
        criteria: [
          {
            id: 'legend',
            name: 'Legend',
            role: 'mandatory',
            anchors: [0, 1].map((score) => ({ score, observable: `Looks like ${score}` })),
            passAt: 1,
            evidence: ['screenshot']
          }
        ],
        minimumScored: 0
      },
      artifacts: [{ id: 'page', kind: 'screenshot', path: 'page.png' }],
      maxSamples: 1,
      pairwise: false
    }
    const [check] = completeObjective.signals
    const signal = { ...check, id: 'quality', probe: { kind: 'rubric' as const, rubric } }
    const loop = makeAdaptiveLoop({ ...completeObjective, signals: [signal] }, null)
    const older = mocks.capabilities
    const onSave = renderForm(loop)
    type('What is judged', 'A legend')
    expect(screen.getByText("This host's assessor can't read screenshots yet.")).toBeInTheDocument()
    save()
    expect(onSave).not.toHaveBeenCalled()
    cleanup()

    mocks.capabilities = [...older, 'loops.rubric-screenshots.v1']
    try {
      const onSaveNewer = renderForm(loop)
      type('What is judged', 'A legend')
      expect(screen.getByText(/Quirky can't remove secrets from a picture/)).toBeInTheDocument()
      save()
      expect(onSaveNewer.mock.calls[0][0]).toHaveProperty(
        'adaptive.objective.signals.0.probe.rubric.artifacts',
        rubric.artifacts
      )
    } finally {
      mocks.capabilities = older
    }
  })

  it('still renames a stored loop whose evaluator a new goal could not have', () => {
    const [check] = completeObjective.signals
    const probe = { kind: 'evaluator' as const, condition: 'it reads well' }
    const onSave = renderForm(
      makeAdaptiveLoop(
        { ...completeObjective, signals: [{ ...check, probe }] },
        null,
        { agent: 'codex' },
        { config: { caps: { maxCostUsd: 5 } } }
      )
    )
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })
    save()
    expect(onSave.mock.calls[0]?.[0]).toEqual({ name: 'Renamed' })
  })

  it('removes the goal and its budget but not the limits when the loop returns to Standard', () => {
    const onSave = renderForm(
      makeAdaptiveLoop(improveObjective, null, {}, { config: goalWithMore })
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Standard' }))
    expect(screen.getByText(/This removes the goal and its constraints/)).toBeInTheDocument()
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ adaptive: null, budget: null })
  })

  it('removes the progress advice with the goal, and hides its setting', () => {
    const onSave = renderForm(
      makeAdaptiveLoop(
        completeObjective,
        null,
        {},
        { config: { referee: { version: 1, mode: 'advise' } } }
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Standard' }))
    expect(screen.queryByText('When the approach stops paying off')).not.toBeInTheDocument()
    expect(screen.getByText(/This removes the goal .* and progress advice/)).toBeInTheDocument()
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ adaptive: null, referee: null })
  })

  it('turns the done check of a Standard loop into a required signal', () => {
    const loop = makeAdaptiveLoop(completeObjective, null)
    delete loop.config.adaptive
    loop.config.done = {
      check: { command: 'pnpm test', timeoutSeconds: 300, runWhen: 'every-iteration' }
    }
    const onSave = renderForm(loop)
    fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
    save()
    expect(onSave.mock.calls[0][0]).toMatchObject({
      done: {},
      adaptive: { objective: { signals: [{ required: true, probe: { command: 'pnpm test' } }] } }
    })
  })

  it('keeps the timeout, timing and lines of the done check it turns into a signal', () => {
    const loop = makeAdaptiveLoop(completeObjective, null)
    delete loop.config.adaptive
    loop.config.done = {
      check: { command: 'cd app\npnpm test', timeoutSeconds: 600, runWhen: 'on-claim' }
    }
    const onSave = renderForm(loop)
    fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
    save()
    expect(onSave.mock.calls[0][0].adaptive.objective.signals).toEqual([
      {
        id: 'check-1',
        required: true,
        runWhen: 'on-claim',
        probe: { kind: 'command', command: 'cd app\npnpm test', timeoutSeconds: 600 }
      }
    ])
  })

  it('can still save after another client changed something else', () => {
    const onSave = vi.fn()
    const opened = makeAdaptiveLoop(improveObjective, null, { revisions: { action: 1, config: 1 } })
    const { rerender } = render(editForm(opened, onSave))
    fireEvent.change(screen.getByLabelText('Target (optional)'), { target: { value: '80' } })
    const live = makeAdaptiveLoop(
      improveObjective,
      null,
      { revisions: { action: 1, config: 2 } },
      { config: { askBeforeNext: true } }
    )
    rerender(editForm(live, onSave))
    expect(screen.queryByText(/changed elsewhere/)).not.toBeInTheDocument()
    save()
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('askBeforeNext')
  })

  it('says so before a save replaces a goal another client changed', () => {
    const onSave = vi.fn()
    const opened = makeAdaptiveLoop(improveObjective, null, { revisions: { action: 1, config: 1 } })
    const { rerender } = render(editForm(opened, onSave))
    fireEvent.change(screen.getByLabelText('Target (optional)'), { target: { value: '80' } })
    rerender(
      editForm(
        makeAdaptiveLoop({ ...improveObjective, minimumChange: 9 }, null, {
          revisions: { action: 1, config: 2 }
        }),
        onSave
      )
    )
    expect(screen.getByText(/changed elsewhere/)).toBeInTheDocument()
  })

  it('names a limit the host would refuse before saving', () => {
    renderForm(
      makeAdaptiveLoop(completeObjective, null, {}, { config: { caps: { maxCostUsd: 1 } } })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    fireEvent.change(screen.getByLabelText('Cost (USD)'), { target: { value: '1' } })
    expect(
      screen.getByText(/The cost kept for final checks must be smaller than the cost cap/)
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('leaves a goal it can not read out of the change', () => {
    const loop = makeAdaptiveLoop(improveObjective, null)
    loop.config.adaptive = JSON.parse(
      '{"version":2,"evidenceScope":"loop","objective":{"kind":"explore"}}'
    )
    const onSave = renderForm(loop)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'Renamed' })
  })
})

describe('editing competing approaches', () => {
  const racing = (
    config: Partial<LoopConfig> = {},
    overrides: Partial<LoopSnapshot> = {}
  ): LoopSnapshot =>
    makeAdaptiveLoop(
      completeObjective,
      null,
      { worktreeId: 'repo::/work', ...overrides },
      { config: { race: raceOf(2), ...config } }
    )
  const turnOn = (): void => {
    fireEvent.click(screen.getByRole('switch', { name: 'Competing approaches' }))
  }

  it('turns them on only after the work was confirmed to change files alone', () => {
    const onSave = renderForm(racing({ race: undefined }))
    openAdvanced()
    turnOn()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.click(screen.getByLabelText('This work only changes files'))
    save()
    expect(onSave.mock.calls[0][0]).toEqual({
      race: raceOf(2, { workerMinutes: 30, workerCostUsd: null, wallMinutes: 90, maxRaces: 3 })
    })
  })

  it("starts new workers with the loop's own model and effort", () => {
    const ownAgent = { model: 'opus', effort: 'high' }
    const onSave = renderForm(racing({ race: undefined }, { ownAgent }))
    openAdvanced()
    turnOn()
    fireEvent.click(screen.getByLabelText('This work only changes files'))
    fireEvent.click(screen.getByRole('button', { name: 'Add a worker' }))
    save()
    const { approaches } = onSave.mock.calls[0][0].race
    expect(approaches).toHaveLength(3)
    for (const approach of approaches) {
      expect(approach).toMatchObject({ agent: 'claude', ...ownAgent })
    }
  })

  it('keeps the keyboard in the list when the button someone pressed goes away', () => {
    renderForm(racing({ race: raceOf(3) }))
    openAdvanced()
    const press = (name: string): void => {
      const button = screen.getByRole('button', { name })
      button.focus()
      fireEvent.click(button)
    }
    press('Add a worker')
    expect(screen.queryByRole('button', { name: 'Add a worker' })).toBeNull()
    expect(screen.getByLabelText('Agent for worker 4')).toHaveFocus()
    press('Remove worker 2')
    expect(screen.getByLabelText('Agent for worker 2')).toHaveFocus()
    press('Remove worker 3')
    expect(screen.queryByRole('button', { name: /^Remove worker/ })).toBeNull()
    expect(screen.getByLabelText('Agent for worker 2')).toHaveFocus()
  })

  it('removes them for good when they are turned off', () => {
    const onSave = renderForm(racing())
    openAdvanced()
    turnOn()
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ race: null })
  })

  it('names what the goal rules out, and saves another change beside it', () => {
    const unshared = raceOf(2, { workerCostUsd: null })
    const onSave = renderForm(racing({ caps: { maxCostUsd: 5 }, race: unshared }))
    openAdvanced()
    expect(screen.getByRole('alert')).toHaveTextContent('Set the cost per worker.')
    type('Minutes per worker', '5')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    type('Minutes per worker', '10')
    type('Name', 'Another name')
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'Another name' })
  })

  it('keeps settings from a newer version when something else is saved', () => {
    const newer = { ...raceOf(2), version: JSON.parse('2') }
    const onSave = renderForm(racing({ race: newer }))
    openAdvanced()
    expect(screen.getByText(/These settings come from a newer Quirky/)).toBeInTheDocument()
    type('Name', 'Another name')
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'Another name' })
  })
})

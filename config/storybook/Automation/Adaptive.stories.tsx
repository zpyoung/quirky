import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { AdaptiveGoalPanel } from '@/fork-loops/adaptive/AdaptiveGoalPanel'
import { AdaptivePlanPreview } from '@/fork-loops/adaptive/AdaptivePlanPreview'
import { AdaptiveTrend } from '@/fork-loops/adaptive/AdaptiveTrend'
import { LoopAttemptTimeline } from '@/fork-loops/adaptive/LoopAttemptTimeline'
import { LoopRubricJudgment } from '@/fork-loops/adaptive/LoopRubricJudgment'
import { LOCAL_LOOP_HOST } from '@/fork-loops/loop-host'
import { LoopIterationDetail } from '@/fork-loops/LoopIterationDetail'
import { adaptiveLoopView } from '../../../src/shared/fork-loops/adaptive-loop-view'
import type { AdaptiveLoopConfig } from '../../../src/shared/fork-loops/adaptive-objective'
import type { LoopAttempt } from '../../../src/shared/fork-loops/loop-attempt'
import type { LoopRubricJudgmentView } from '../../../src/shared/fork-loops/loop-rubric-judgment'
import type { IterationSummary } from '../../../src/shared/fork-loops/loop-types'
import { adaptiveSnapshot, complete, improve, never, timestamp, useLoopFixture } from './loop-data'

function Goal({ adaptive }: { adaptive: AdaptiveLoopConfig }): React.JSX.Element | null {
  const loop = adaptiveSnapshot(adaptive)
  const view = adaptiveLoopView(loop, timestamp)
  return view ? (
    <AdaptiveGoalPanel
      loop={loop}
      adaptive={adaptive}
      view={view}
      iterations={null}
      host={LOCAL_LOOP_HOST}
      capabilities={[]}
      busy={false}
      onAccept={() => {}}
      onOpenIteration={() => {}}
    />
  ) : null
}

const reviewGoal: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'review',
        label: 'Keyboard review',
        required: true,
        runWhen: 'on-claim',
        probe: {
          kind: 'rubric',
          rubric: {
            rubric: {
              version: 1,
              id: 'search-review',
              revision: 1,
              minimumScored: 0,
              criteria: [
                {
                  id: 'keyboard',
                  name: 'Keyboard access',
                  role: 'mandatory',
                  passAt: 1,
                  evidence: ['diff'],
                  anchors: [
                    { score: 0, observable: 'Search cannot be reached by keyboard.' },
                    { score: 1, observable: 'Tab reaches the search control.' }
                  ]
                }
              ]
            },
            artifacts: [{ id: 'search-diff', kind: 'diff' }],
            maxSamples: 1,
            pairwise: false
          }
        }
      }
    ]
  }
}

const judgment: LoopRubricJudgmentView = {
  id: 'review-2',
  signalId: 'review',
  rubricId: 'search-review',
  rubricRevision: 1,
  objectiveRevision: 1,
  at: timestamp,
  outcome: 'pass',
  reasons: [],
  criteria: [
    {
      id: 'keyboard',
      role: 'mandatory',
      status: 'pass',
      reason: null,
      disagreement: false,
      missingEvidence: [],
      name: 'Keyboard access',
      score: 1,
      rationale: 'Tab reaches the search control.',
      evidence: []
    }
  ],
  artifacts: [],
  assessor: { binary: 'codex', model: null },
  calls: { count: 1, costUsd: null, unmeasured: 1 }
}

const attempt: LoopAttempt = {
  version: 1,
  loopId: 'storybook-loop',
  n: 2,
  attempt: 1,
  scope: { objectiveRevision: '1', queueItemId: null, measureDefinition: 'search-latency' },
  input: { identity: 'search-input', parentCheckpoint: null, restored: false, steered: false },
  claimed: { hypothesis: 'An index can avoid a full scan.', approach: 'Use a prefix index.' },
  verified: {
    observations: [],
    measurement: {
      value: 108,
      unit: 'ms',
      reliability: 'stable',
      better: 'down',
      minimumChange: 5,
      target: 100
    },
    delta: { value: -22, unit: 'ms', reliability: 'stable' },
    failureSignature: null,
    treeAfter: null,
    changedPaths: 2,
    inScope: true
  },
  activity: 'work',
  time: { startedAt: timestamp, endedAt: timestamp + 45_000, activeMs: 45_000, externalWaitMs: 0 },
  cost: { micros: null, quality: 'unavailable', operationIds: [] },
  disposition: 'advanced',
  actionTaken: null,
  evidence: [{ kind: 'check', ref: 'search-check' }],
  dropped: { observations: 0, evidence: 0, operationIds: 0 }
}

function Attempts({
  state
}: {
  state: 'populated' | 'empty' | 'retry' | 'loading'
}): React.JSX.Element | null {
  const [selected, setSelected] = useState<Pick<IterationSummary, 'n' | 'attempt'> | null>(null)
  const ready = useLoopFixture(() => {
    let tried = false
    return {
      methods: {
        attempts:
          state === 'loading'
            ? never
            : async () => {
                if (state === 'retry' && !tried) {
                  tried = true
                  throw new Error('Report temporarily unavailable')
                }
                return {
                  version: 1,
                  attempts: state === 'empty' ? [] : [attempt],
                  omitted: 0,
                  findings: []
                }
              },
        iterations: async () => [
          {
            n: attempt.n,
            attempt: attempt.attempt,
            startedAt: attempt.time.startedAt,
            endedAt: attempt.time.endedAt,
            endReason: 'settled',
            check: null,
            evaluator: null,
            diff: null,
            treeBefore: null,
            treeAfter: null,
            costUsd: null,
            markers: [],
            protectedPathHits: [],
            checkpointCommit: null,
            outputTail: 'Search benchmark: 108 ms after indexing.'
          }
        ]
      }
    }
  })
  return ready ? (
    <>
      <LoopAttemptTimeline
        loopId={attempt.loopId}
        host={LOCAL_LOOP_HOST}
        version="1"
        adaptive={improve}
        revision={1}
        namesAgents={false}
        onOpenIteration={setSelected}
      />
      {selected ? (
        <LoopIterationDetail
          key={`${selected.n}.${selected.attempt}`}
          loopId={attempt.loopId}
          host={LOCAL_LOOP_HOST}
          iteration={selected}
          recent={undefined}
          adaptive={improve}
          goalRevision={1}
          namesAgents={false}
          onBack={() => setSelected(null)}
        />
      ) : null}
    </>
  ) : null
}

const meta = {
  title: 'Automation/Adaptive',
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="w-full max-w-md space-y-3 p-3">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const CompletionGoal: Story = {
  render: () => <Goal adaptive={complete} />,
  async play({ canvas }) {
    await expect(canvas.getByText('Search compatibility')).toBeVisible()
  }
}

export const ImprovementWaitingForReading: Story = {
  render: () => <Goal adaptive={improve} />,
  async play({ canvas }) {
    await expect(canvas.getByText(/Target 100 ms/)).toBeVisible()
  }
}

export const MeasurementPlan: Story = {
  render: () => (
    <AdaptivePlanPreview adaptive={improve} caps={{ maxIterations: 6, maxActiveMinutes: 30 }} />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('heading', { name: 'What Quirky will measure' })).toBeVisible()
    await expect(canvas.getByText(/pnpm measure:search/)).toBeVisible()
  }
}

export const QueueItemPlan: Story = {
  render: () => (
    <AdaptivePlanPreview adaptive={{ ...complete, evidenceScope: 'queue-item' }} caps={{}} />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText(/Each queue item must prove the goal/)).toBeVisible()
  }
}

export const RubricPlan: Story = {
  render: () => <AdaptivePlanPreview adaptive={reviewGoal} caps={{ maxIterations: 6 }} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('heading', { name: 'What Quirky will measure' })).toBeVisible()
    await expect(canvas.getByText(/rubric/i)).toBeVisible()
  }
}

export const RubricPassed: Story = {
  render: () => <LoopRubricJudgment judgment={judgment} adaptive={reviewGoal} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('region', { name: 'Rubric judgment' })).toHaveTextContent(
      'Keyboard access'
    )
    await expect(canvas.getByText('Tab reaches the search control.')).toBeVisible()
  }
}

export const RubricCouldNotJudge: Story = {
  render: () => (
    <LoopRubricJudgment
      judgment={{ ...judgment, outcome: 'unknown', missedPictures: true, criteria: [] }}
      adaptive={reviewGoal}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('Could not judge')).toBeVisible()
    await expect(canvas.getByText(/didn't get to see every picture/)).toBeVisible()
  }
}

export const MetricReadings: Story = {
  render: () => (
    <AdaptiveTrend
      unit="ms"
      points={[
        { iteration: { n: 1, attempt: 1 }, at: timestamp, value: 130, verdict: 'first' },
        {
          iteration: { n: 2, attempt: 1 },
          at: timestamp + 45_000,
          value: 108,
          verdict: 'progress'
        },
        { iteration: { n: 3, attempt: 1 }, at: timestamp + 90_000, value: null, verdict: 'unknown' }
      ]}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('region', { name: 'Readings' })).toHaveTextContent('108 ms')
    await expect(canvas.getByText('First reading')).toBeVisible()
  }
}

export const AttemptsRecorded: Story = {
  render: () => <Attempts state="populated" />,
  async play({ canvas, userEvent }) {
    const trigger = canvas.getByRole('button', { name: 'Attempts' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText(/Agent said: Use a prefix index/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Show the evidence of iteration 2' }))
    await expect(await canvas.findByText('Search benchmark: 108 ms after indexing.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }))
    await expect(canvas.queryByRole('region', { name: 'Iteration 2' })).not.toBeInTheDocument()
  }
}

export const AttemptsEmpty: Story = {
  render: () => <Attempts state="empty" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Attempts' }))
    await expect(await canvas.findByText('No attempts recorded yet')).toBeVisible()
  }
}

export const AttemptsLoading: Story = {
  render: () => <Attempts state="loading" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Attempts' }))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Loading')
  }
}

export const AttemptsReadRetry: Story = {
  render: () => <Attempts state="retry" />,
  async play({ canvas, userEvent }) {
    const trigger = canvas.getByRole('button', { name: 'Attempts' })
    await userEvent.click(trigger)
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Could not load this from the host.'
    )
    await userEvent.click(trigger)
    await userEvent.click(trigger)
    await expect(await canvas.findByText(/Agent said: Use a prefix index/)).toBeVisible()
  }
}

import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import { LoopRacePanel } from '@/fork-loops/adaptive/LoopRacePanel'
import { LoopRestoreDialog } from '@/fork-loops/adaptive/LoopRestoreDialog'
import { LoopResults } from '@/fork-loops/adaptive/LoopResults'
import { LOCAL_LOOP_HOST } from '@/fork-loops/loop-host'
import {
  LOOPS_RACES_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../../src/shared/fork-loops/capability'
import type {
  LoopCheckpointList,
  LoopRestorePreview
} from '../../../src/shared/fork-loops/loop-checkpoint'
import type { LoopRaceView, RaceWorkerView } from '../../../src/shared/fork-loops/loop-race'
import type { LoopRaceConfig } from '../../../src/shared/fork-loops/loop-race-config'
import { adaptiveSnapshot, improve, never, timestamp, useLoopFixture } from './loop-data'

const baseLoop = adaptiveSnapshot()
const config: LoopRaceConfig = {
  version: 1,
  waves: 1,
  workerMinutes: 5,
  workerCostUsd: null,
  wallMinutes: 10,
  onStall: false,
  maxRaces: 3,
  filesOnly: true,
  approaches: [
    { agent: 'codex', model: null, effort: null, hint: 'Use a prefix index.' },
    { agent: 'claude', model: null, effort: null, hint: 'Batch lookups.' }
  ]
}

function raceFixture(state: LoopRaceView['state']): LoopRaceView {
  const waiting = state === 'needs-choice'
  const running = state === 'running'
  return {
    id: 'search-race',
    loopId: baseLoop.id,
    revision: 1,
    state,
    reason: null,
    purpose: 'apply',
    trigger: 'person',
    compareWith: null,
    config,
    start: { checkpoint: 1, measured: null },
    selected: waiting ? 2 : null,
    selectionReason: null,
    alternatives: waiting ? [3] : [],
    saved: waiting ? [2, 3] : [],
    gain: null,
    modes: null,
    createdAt: timestamp,
    deadlineAt: null,
    endedAt: running || waiting ? null : timestamp + 60_000,
    retained: [],
    workers: config.approaches.map((asked, index): RaceWorkerView => ({
      lane: index + 1,
      wave: 1,
      opId: `worker-${index + 1}`,
      state: running ? (index === 0 ? 'sent' : 'launching') : 'checked',
      reason: null,
      asked,
      ran: {
        agent: asked.agent,
        model: null,
        effort: null,
        worktreeId: `race-worktree-${index}`,
        paneKey: `race-pane-${index}`,
        ptyId: null,
        sessionId: null
      },
      parent: null,
      candidate: waiting ? index + 2 : null,
      duplicateOf: null,
      measured: null,
      standing: waiting ? 'frontier' : null,
      startedAt: timestamp,
      endedAt: running ? null : timestamp + 45_000,
      activeMs: running ? null : 45_000,
      cost: { usd: null, heldUsd: null, quality: 'none' }
    }))
  }
}

const preview: LoopRestorePreview = {
  reference: {
    version: 1,
    loopId: baseLoop.id,
    checkpoint: 2,
    objectiveRevision: 1,
    scope: 'loop',
    attempt: { n: 2, attempt: 1 },
    input: 'search-input',
    outputs: null,
    epoch: 0
  },
  token: 'search-restore-preview',
  files: [
    { path: 'src/search/index.ts', change: 'replace', owner: 'loop', state: 'ready', reason: null },
    {
      path: 'src/search/query.ts',
      change: 'replace',
      owner: 'other',
      state: 'blocked',
      reason: null
    }
  ],
  diff: '',
  diffTruncated: false,
  effects: [],
  recovery: { state: 'full', reasons: [] }
}

const checkpointList: LoopCheckpointList = {
  checkpoints: [
    {
      reference: preview.reference,
      at: timestamp,
      roles: ['best', 'latest'],
      parent: null,
      restoredFrom: null,
      metrics: { kind: 'reading', value: 92, unit: 'ms', readings: 2 },
      standing: 'better',
      evidence: [],
      unmet: [],
      eligible: true,
      ineligibleReason: null,
      withdrawnReason: null,
      cost: { iterationsCompleted: 2, activeMs: 90_000, costUsd: null },
      recovery: preview.recovery
    }
  ],
  restores: [],
  effects: [],
  comparison: {
    metrics: [
      {
        id: 'metric',
        label: 'Search latency',
        unit: 'ms',
        direction: 'decrease',
        minimumChange: 5,
        limit: null
      }
    ],
    order: null,
    baseline: null,
    current: 2,
    results: [
      {
        checkpoint: 2,
        replaces: [],
        standing: 'frontier',
        selectable: true,
        reasons: [],
        dominatedBy: [],
        tiedWith: [],
        uncertainAgainst: [],
        spendingIsKnown: false,
        measures: { metric: { value: 92, low: 91, high: 93, readings: 2, needed: 2, reason: null } }
      }
    ],
    selection: { kind: 'selected', checkpoint: 2, reason: 'only_candidate' },
    choice: null
  }
}

function Race({
  state
}: {
  state: 'empty' | 'running' | 'needs-choice' | 'unsupported'
}): React.JSX.Element | null {
  const hasRace = state === 'running' || state === 'needs-choice'
  const first = hasRace ? raceFixture(state) : null
  const ready = useLoopFixture(() => {
    let latest = first
    return {
      methods: {
        races: async () => (latest ? [latest] : []),
        startRace: async () => {
          latest = raceFixture('running')
          return latest
        },
        previewRestore: async () => preview,
        answerRace: async ({ answer }) => {
          const next: LoopRaceView = {
            ...(latest ?? raceFixture('needs-choice')),
            state:
              answer.kind === 'apply' ? 'applied' : answer.kind === 'cancel' ? 'cancelled' : 'kept',
            revision: 2,
            endedAt: timestamp + 60_000
          }
          if (answer.kind === 'apply') {
            next.selected = answer.checkpoint
          }
          latest = next
          return next
        }
      }
    }
  })
  return ready ? (
    <LoopRacePanel
      loop={{
        ...baseLoop,
        state: 'paused',
        pauseReason: 'user',
        revisions: { action: 1, config: 1 },
        config: { ...baseLoop.config, race: config },
        race: first
          ? {
              id: first.id,
              state: first.state,
              revision: first.revision,
              workers: { total: 2, working: state === 'running' ? 2 : 0 }
            }
          : undefined
      }}
      adaptive={improve}
      host={LOCAL_LOOP_HOST}
      capabilities={state === 'unsupported' ? [] : [LOOPS_RACES_RUNTIME_CAPABILITY]}
    />
  ) : null
}

function Restore({
  state
}: {
  state: 'preview' | 'retry' | 'loading' | 'matching' | 'conflict'
}): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const ready = useLoopFixture(() => {
    let reads = 0
    return {
      methods: {
        previewRestore:
          state === 'loading'
            ? never
            : async () => {
                if (++reads === 1 && state === 'retry') {
                  throw new Error('Checkpoint currently unavailable')
                }
                return state === 'matching' ? { ...preview, files: [] } : preview
              },
        applyRestore: async (_loopId, selection) => ({
          seq: 1,
          checkpoint: selection.checkpoint,
          trigger: 'user',
          at: timestamp,
          ...(state === 'conflict'
            ? { state: 'conflict', files: [], reason: null, differs: selection.paths, diff: null }
            : { state: 'applied', files: selection.paths, reason: null, differs: [], diff: null })
        })
      }
    }
  })
  return (
    <>
      <Button onClick={() => setOpen(true)}>Preview restore</Button>
      {ready && open ? (
        <LoopRestoreDialog
          loopId={baseLoop.id}
          checkpoint={2}
          host={LOCAL_LOOP_HOST}
          onRestored={() => {}}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

function Results({ state }: { state: 'empty' | 'saved' | 'running' }): React.JSX.Element | null {
  const ready = useLoopFixture(() => {
    let list = checkpointList
    if (state === 'empty' && list.comparison) {
      list = {
        ...list,
        checkpoints: [],
        comparison: {
          ...list.comparison,
          current: null,
          results: [],
          selection: { kind: 'none', reason: 'no_candidates' }
        }
      }
    }
    return {
      methods: {
        checkpoints: async () => list,
        chooseCheckpoint: async (_loop, checkpoint) => {
          if (list.comparison) {
            list = {
              ...list,
              comparison: {
                ...list.comparison,
                selection:
                  checkpoint === null
                    ? { kind: 'selected', checkpoint: 2, reason: 'only_candidate' }
                    : { kind: 'selected', checkpoint, reason: 'user_choice' },
                choice: checkpoint === null ? null : { checkpoint, at: timestamp }
              }
            }
          }
          return list
        },
        previewRestore: async () => preview,
        applyRestore: async (_loopId, selection) => ({
          seq: 1,
          checkpoint: selection.checkpoint,
          trigger: 'user',
          state: 'applied',
          at: timestamp,
          files: selection.paths,
          reason: null,
          differs: [],
          diff: null
        })
      }
    }
  })
  return ready ? (
    <LoopResults
      loop={{ ...baseLoop, state: state === 'running' ? 'running' : 'paused' }}
      adaptive={improve}
      host={LOCAL_LOOP_HOST}
      capabilities={[LOOPS_TRADEOFFS_RUNTIME_CAPABILITY]}
    />
  ) : null
}

const meta = {
  title: 'Automation/Races',
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="w-full max-w-lg p-3">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const NoRaceYet: Story = {
  render: () => <Race state="empty" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Competing approaches' }))
    await expect(await canvas.findByText('No race yet.')).toBeVisible()
  }
}

export const StartRace: Story = {
  render: () => <Race state="empty" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Try competing approaches' }))
    await expect(await canvas.findByRole('listitem', { name: 'Worker 1' })).toHaveTextContent(
      'Working'
    )
  }
}

export const RaceUnsupported: Story = {
  render: () => <Race state="unsupported" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Update Quirky on this host to race approaches.')).toBeVisible()
  }
}

export const WorkersRunning: Story = {
  render: () => <Race state="running" />,
  async play({ canvas }) {
    const worker = await canvas.findByRole('listitem', { name: 'Worker 1' })
    await expect(worker).toHaveTextContent('Working')
    await expect(canvas.getByRole('listitem', { name: 'Worker 2' })).toBeVisible()
  }
}

export const RaceNeedsChoice: Story = {
  render: () => <Race state="needs-choice" />,
  async play({ canvas, canvasElement, userEvent }) {
    const worker = await canvas.findByRole('listitem', { name: 'Worker 1' })
    await userEvent.click(within(worker).getByRole('button', { name: 'Preview and apply' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Apply the result of worker 1'
    })
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Apply 1 file' }))
    await expect(await within(dialog).findByRole('status')).toHaveTextContent(
      'Applied the result of worker 1'
    )
  }
}

export const RestorePreview: Story = {
  render: () => <Restore state="preview" />,
  async play({ canvasElement, userEvent }) {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', {
        name: 'Restore checkpoint 2'
      })
    )
    const apply = await dialog.findByRole('button', { name: 'Restore 1 file' })
    await expect(dialog.getByRole('checkbox', { name: /src\/search\/query.ts/ })).toBeDisabled()
    await userEvent.click(apply)
    await expect(await dialog.findByRole('status')).toHaveTextContent('Restored 1 file.')
  }
}

export const RestoreReadRetry: Story = {
  render: () => <Restore state="retry" />,
  async play({ canvasElement, userEvent }) {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Could not load this from the host.'
    )
    await userEvent.click(dialog.getByRole('button', { name: 'Preview again' }))
    await expect(await dialog.findByRole('button', { name: 'Restore 1 file' })).toBeEnabled()
  }
}

export const RestoreConflict: Story = {
  render: () => <Restore state="conflict" />,
  async play({ canvasElement, userEvent }) {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await userEvent.click(await dialog.findByRole('button', { name: 'Restore 1 file' }))
    await expect(await dialog.findByRole('alert')).toHaveTextContent('Restored nothing.')
    await expect(dialog.getByRole('button', { name: 'Preview again' })).toBeEnabled()
  }
}

export const RestoreLoading: Story = {
  render: () => <Restore state="loading" />,
  async play({ canvasElement }) {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await expect(await dialog.findByRole('status')).toHaveTextContent('Loading')
  }
}

export const RestoreAlreadyMatches: Story = {
  render: () => <Restore state="matching" />,
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => {
      const dialog = body.getByRole('dialog', { name: 'Restore checkpoint 2' })
      return expect(within(dialog).getByText('These files already match.')).toBeVisible()
    })
  }
}

export const NoMeasuredResults: Story = {
  render: () => <Results state="empty" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Results' }))
    await expect(await canvas.findByText('No result has been measured yet.')).toBeVisible()
  }
}

export const PreferredResult: Story = {
  render: () => <Results state="saved" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Results' }))
    await expect(await canvas.findByText('Preferred')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Preview restore' })).toBeEnabled()
  }
}

export const ChooseAndClearResult: Story = {
  render: () => <Results state="saved" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Results' }))
    await userEvent.click(await canvas.findByRole('button', { name: 'Choose' }))
    await expect(
      await canvas.findByText('Its files are kept. Nothing in the workspace changed.')
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear choice' }))
    await expect(await canvas.findByRole('button', { name: 'Choose' })).toBeEnabled()
  }
}

export const ResultRestoreBlockedWhileRunning: Story = {
  render: () => <Results state="running" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Results' }))
    await expect(await canvas.findByRole('button', { name: 'Preview restore' })).toBeDisabled()
    await expect(canvas.getByText('Pause the loop first.')).toBeVisible()
  }
}

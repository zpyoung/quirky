import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Button } from '@/components/ui/button'
import { LoopIterationHandoff } from '@/fork-loops/LoopIterationHandoff'
import { LoopRail } from '@/fork-loops/LoopRail'
import { LoopSetupDialog } from '@/fork-loops/LoopSetupDialog'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../src/shared/constants'
import type { HandoffManifest } from '../../../src/packages/plugin-sdk/handoff'
import type { LoopSnapshot } from '../../../src/shared/fork-loops/loop-types'
import { loopSnapshot, never, paneKey, timestamp, useLoopFixture } from './loop-data'

function Setup({ mode }: { mode: 'ready' | 'no-agent' | 'busy' }): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const ready = useLoopFixture(() => ({
    store: {
      detectedAgentIds: mode === 'no-agent' ? [] : ['codex'],
      loopsById: {},
      loopIdByPaneKey: {}
    },
    methods: {
      create:
        mode === 'busy'
          ? never
          : async ({ worktreeId, name, agent, preset, config }) =>
              loopSnapshot({ worktreeId, name, agent, preset, config })
    }
  }))
  return (
    <>
      <Button onClick={() => setOpen(true)}>New loop</Button>
      {ready && open ? (
        <LoopSetupDialog
          open={open}
          worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
          prefill={{
            operationId: 'storybook-setup-operation',
            name: 'Search benchmark',
            prompt: 'Improve search without changing results.'
          }}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  )
}

function Rail({
  initial,
  retry = false
}: {
  initial: LoopSnapshot
  retry?: boolean
}): React.JSX.Element {
  const ready = useLoopFixture(() => {
    let refused = false
    let nextItem = 0
    const current = (): LoopSnapshot => useAppStore.getState().loopsById[initial.id] ?? initial
    return {
      store: { loopsById: { [initial.id]: initial }, loopIdByPaneKey: { [paneKey]: initial.id } },
      methods: {
        pause: async () => {
          if (retry && !refused) {
            refused = true
            throw new Error('The iteration is still settling. Try again.')
          }
          return { ...current(), state: 'paused', pauseReason: 'user', currentIteration: undefined }
        },
        resume: async (_loopId, options) => {
          const loop = current()
          const add = options?.addIterations
          return {
            ...loop,
            state: 'running',
            pauseReason: undefined,
            config:
              add === undefined
                ? loop.config
                : {
                    ...loop.config,
                    caps: { ...loop.config.caps, maxIterations: loop.iterationsCompleted + add }
                  }
          }
        },
        queue: async (_loopId, operation) => {
          const loop = current()
          const queue = (loop.queue ?? []).toSorted((a, b) => a.position - b.position)
          switch (operation.op) {
            case 'add':
              queue.splice(operation.position ?? queue.length, 0, {
                id: `storybook-item-${++nextItem}`,
                body: operation.body,
                state: 'pending',
                position: 0
              })
              break
            case 'edit': {
              const index = queue.findIndex(({ id }) => id === operation.id)
              queue[index] = { ...queue[index], body: operation.body }
              break
            }
            case 'move': {
              const index = queue.findIndex(({ id }) => id === operation.id)
              const [item] = queue.splice(index, 1)
              queue.splice(operation.position, 0, item)
              break
            }
            case 'remove':
              queue.splice(
                queue.findIndex(({ id }) => id === operation.id),
                1
              )
              break
          }
          return { ...loop, queue: queue.map((item, position) => ({ ...item, position })) }
        },
        steer: async () => current(),
        edit: async (
          _loopId,
          {
            name,
            adaptive,
            checkpoints,
            budget,
            handoff,
            referee,
            agents,
            race,
            resetApproval,
            ...patch
          }
        ) => {
          const loop = current()
          return {
            ...loop,
            name: name ?? loop.name,
            config: {
              ...loop.config,
              ...patch,
              adaptive: adaptive === null ? undefined : (adaptive ?? loop.config.adaptive),
              checkpoints:
                checkpoints === null ? undefined : (checkpoints ?? loop.config.checkpoints),
              budget: budget === null ? undefined : (budget ?? loop.config.budget),
              handoff: handoff === null ? undefined : (handoff ?? loop.config.handoff),
              referee: referee === null ? undefined : (referee ?? loop.config.referee),
              agents: agents === null ? undefined : (agents ?? loop.config.agents),
              race: race === null ? undefined : (race ?? loop.config.race),
              resetApproval:
                resetApproval === null ? undefined : (resetApproval ?? loop.config.resetApproval)
            }
          }
        },
        stop: async () => ({ ...current(), state: 'stopped', currentIteration: undefined })
      }
    }
  })
  return (
    <div className="relative h-[32rem] w-80">{ready ? <LoopRail paneKey={paneKey} /> : null}</div>
  )
}

const running = loopSnapshot({ currentIteration: { n: 1, phase: 'working', startedAt: timestamp } })
const queueLoop = loopSnapshot({
  preset: 'queue',
  name: 'Search follow-ups',
  config: {
    ...running.config,
    promptSource: { kind: 'queue', repeatQueue: false }
  }
})

const limit = { limit: null, spent: null }
const handoff: HandoffManifest = {
  version: 1,
  id: 'handoff-2',
  start: 'new-attempt',
  policy: {
    requested: 'adaptive',
    effective: 'evidence-only',
    reason: 'A fresh approach was requested.',
    revision: 1
  },
  isolation: { session: 'fresh', workspace: 'disposable', memory: 'excluded', gaps: [] },
  input: null,
  checkpoint: null,
  parentAttempt: '1.1',
  inputs: [],
  authority: { permissions: [], approvals: [], authors: [] },
  allowance: { attempts: limit, activeMs: limit, costUsd: limit },
  effects: [],
  audit: { previousAttempts: ['1.1'], withheld: [] }
}

const meta = { title: 'Automation/Loops', tags: ['autodocs'] } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const SetupReady: Story = {
  render: () => <Setup mode="ready" />,
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'New loop' })
    await expect(within(dialog).getByRole('button', { name: 'Start loop' })).toBeEnabled()
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Draft name')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: 'New loop' }))
    const reopened = await body.findByRole('dialog', { name: 'New loop' })
    await expect(within(reopened).getByRole('textbox', { name: 'Name' })).toHaveValue(
      'Search benchmark'
    )
  }
}

export const SetupQueueNeedsItems: Story = {
  render: () => <Setup mode="ready" />,
  async play({ canvasElement, userEvent }) {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await userEvent.click(dialog.getByRole('radio', { name: 'Queue' }))
    await waitFor(() =>
      expect(dialog.getByText('Start over when the queue is empty')).toBeVisible()
    )
    await expect(dialog.getByRole('button', { name: 'Start loop' })).toBeDisabled()
  }
}

export const SetupWithoutAgent: Story = {
  render: () => <Setup mode="no-agent" />,
  async play({ canvasElement }) {
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Start loop' })
    ).toBeDisabled()
  }
}

export const SetupSubmitting: Story = {
  render: () => <Setup mode="busy" />,
  async play({ canvasElement, userEvent }) {
    const start = await within(canvasElement.ownerDocument.body).findByRole('button', {
      name: 'Start loop'
    })
    await userEvent.click(start)
    await expect(start).toBeDisabled()
  }
}

export const RunningRail: Story = {
  render: () => <Rail initial={running} />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('heading', { name: running.name })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Pause' }))
    await expect(await canvas.findByRole('button', { name: 'Resume' })).toBeEnabled()
  }
}

export const PausedAtLimit: Story = {
  render: () => (
    <Rail
      initial={loopSnapshot({
        state: 'paused',
        pauseReason: 'cap-iterations',
        iterationsCompleted: 6
      })}
    />
  ),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Paused', { exact: true })).toBeVisible()
    const count = canvas.getByRole('textbox', { name: 'Iterations to add' })
    await userEvent.clear(count)
    const resume = canvas.getByRole('button', { name: 'Resume' })
    await expect(resume).toBeDisabled()
    await userEvent.type(count, '3')
    await userEvent.click(resume)
    await expect(await canvas.findByRole('button', { name: 'Pause' })).toBeEnabled()
  }
}

export const StopConfirmation: Story = {
  render: () => <Rail initial={running} />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Stop' }))
    await expect(canvas.getByText('Stop the loop')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Now' }))
    await expect(await canvas.findByText('Stopped', { exact: true })).toBeVisible()
  }
}

export const ActionRefusedThenRetried: Story = {
  render: () => <Rail initial={running} retry />,
  async play({ canvas, userEvent }) {
    const pause = canvas.getByRole('button', { name: 'Pause' })
    await userEvent.click(pause)
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'The iteration is still settling.'
    )
    await userEvent.click(pause)
    await expect(await canvas.findByRole('button', { name: 'Resume' })).toBeEnabled()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const AgentHostUnreachable: Story = {
  render: () => <Rail initial={{ ...running, unverifiableSince: timestamp }} />,
  async play({ canvas }) {
    await expect(canvas.getByText('Unverifiable', { exact: true })).toBeVisible()
    await expect(canvas.getByText(/the loop is not advancing/)).toBeVisible()
  }
}

export const DecisionNeeded: Story = {
  render: () => (
    <Rail
      initial={loopSnapshot({
        state: 'paused',
        pauseReason: 'agent-decide',
        pendingQuestion: { kind: 'decide', text: 'Keep the legacy query path?' }
      })}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('Keep the legacy query path?')).toBeVisible()
  }
}

export const EmptyQueue: Story = {
  render: () => <Rail initial={queueLoop} />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('The queue is empty')).toBeVisible()
    const input = canvas.getByRole('textbox', { name: 'New queue item' })
    await userEvent.type(input, 'Measure cold search')
    await userEvent.click(canvas.getByRole('button', { name: 'Add' }))
    await expect(await canvas.findByText('Measure cold search')).toBeVisible()
    await expect(input).toHaveValue('')
  }
}

export const ActiveQueue: Story = {
  render: () => (
    <Rail
      initial={loopSnapshot({
        ...queueLoop,
        queue: [
          { id: 'index', position: 0, body: 'Rebuild index', state: 'done' },
          { id: 'measure', position: 1, body: 'Measure cold search', state: 'in-flight' },
          { id: 'review', position: 2, body: 'Review results', state: 'pending' }
        ]
      })}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('In progress')).toBeVisible()
    await expect(canvas.getByText('Review results')).toBeVisible()
  }
}

export const EvidenceHandoff: Story = {
  render: () => <LoopIterationHandoff manifest={handoff} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('heading', { name: 'Inherited' })).toBeVisible()
  }
}

export const HandoffWithIsolationGaps: Story = {
  render: () => (
    <LoopIterationHandoff
      manifest={{
        ...handoff,
        isolation: {
          session: 'fresh',
          workspace: 'shared',
          memory: 'unverified',
          gaps: ['workspace_shared', 'memory_not_verified']
        },
        effects: [{ operation: 'publish', owner: 'attempt-1', state: 'unresolved', receipt: null }]
      }}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText(/worked in the same folder/)).toBeVisible()
    await expect(canvas.getByText(/may have acted outside the workspace/)).toBeVisible()
  }
}

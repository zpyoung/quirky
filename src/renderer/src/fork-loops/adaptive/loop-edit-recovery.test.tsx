// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  completeObjective,
  makeAdaptiveLoop
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopAgentPlan } from '../../../../shared/fork-loops/loop-agent-plan'
import type { LoopCheckpointPolicy } from '../../../../shared/fork-loops/loop-checkpoint-policy'
import type { LoopConfig, LoopEditPatch } from '../../../../shared/fork-loops/loop-types'
import { LoopEditForm } from '../LoopEditForm'

const OLD_HOST = ['loops.v1', 'loops.adaptive.v1', 'loops.agents.v1']
const HOST = [...OLD_HOST, 'loops.budget.v1', 'loops.checkpoints.v1', 'loops.reset-approval.v1']
const RECOVERY = 'Go back to an earlier result'
const ASK_FIRST = 'Ask me before a fresh session'

const mocks = vi.hoisted(() => ({ capabilities: new Array<string>() }))

vi.mock('@/store', () => ({
  useAppStore: (
    selector: (state: { repos: []; runtimeStatusByEnvironmentId: Map<string, never> }) => unknown
  ) => selector({ repos: [], runtimeStatusByEnvironmentId: new Map<string, never>() })
}))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => mocks.capabilities,
  subscribeLocalRuntimeCapabilityObservation: () => () => undefined
}))
vi.mock('@/components/ui/select', () => ({
  Select: (props: {
    value: string
    onValueChange: (value: string) => void
    children: React.ReactNode
  }) => (
    <select value={props.value} onChange={(event) => props.onValueChange(event.target.value)}>
      {props.children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  )
}))

vi.mock('@/components/agent/AgentLaunchPicker', () => ({ default: () => null }))

const POLICY: LoopCheckpointPolicy = {
  version: 1,
  explorationIterations: 5,
  recovery: 'ask',
  outputs: ['dist/score.txt']
}
const TRIES_ANOTHER_WAY: LoopAgentPlan = {
  version: 1,
  exploration: 'new-approach',
  pool: [],
  maxChanges: 4
}

function openForm(config: Partial<LoopConfig> = {}, worktreeId = 'repo::/work') {
  const loop = makeAdaptiveLoop(completeObjective, null, { worktreeId }, { config })
  const patches: LoopEditPatch[] = []
  render(
    <TooltipProvider>
      <LoopEditForm
        loop={loop}
        busy={false}
        onSave={(patchOver) => patches.push(patchOver(loop))}
        onCancel={vi.fn()}
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
  return () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    return patches.at(-1)
  }
}

const choose = (value: string): void => {
  const select = screen
    .getAllByRole('combobox')
    .find((element) => element.querySelector('option[value="automatic"]'))
  fireEvent.change(select ?? document.body, { target: { value } })
}
const type = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

beforeEach(() => {
  mocks.capabilities = HOST
})
afterEach(cleanup)

it.each(['ask', 'automatic'] as const)('turns on going back with %s', (recovery) => {
  const save = openForm()
  choose(recovery)
  type('Worse iterations allowed in a row', '1')
  expect(save()).toEqual({ checkpoints: { version: 1, explorationIterations: 1, recovery } })
})

it('keeps the outputs a Git loop stores and the form does not show', () => {
  const save = openForm({ checkpoints: POLICY })
  expect(screen.queryByLabelText('Files to keep')).not.toBeInTheDocument()
  choose('automatic')
  expect(save()).toEqual({ checkpoints: { ...POLICY, recovery: 'automatic' } })
})

it('turns it off for good', () => {
  const save = openForm({ checkpoints: POLICY })
  choose('off')
  expect(save()).toEqual({ checkpoints: null })
})

it('names the files a folder needs before it can go back', () => {
  const save = openForm({}, 'folder:f1')
  choose('ask')
  expect(screen.getByText(/A folder workspace has no history/)).toBeInTheDocument()
  type('Files to keep', 'score.txt')
  expect(screen.queryByText(/A folder workspace has no history/)).not.toBeInTheDocument()
  expect(save()).toEqual({
    checkpoints: { version: 1, explorationIterations: 3, recovery: 'ask', outputs: ['score.txt'] }
  })
})

it('offers to ask before a fresh session only when the loop could start one', () => {
  openForm()
  expect(screen.queryByLabelText(ASK_FIRST)).not.toBeInTheDocument()
  cleanup()
  const save = openForm({ agents: TRIES_ANOTHER_WAY })
  fireEvent.click(screen.getByLabelText(ASK_FIRST))
  expect(save()).toEqual({ resetApproval: 'ask' })
  cleanup()
  const stop = openForm({ agents: TRIES_ANOTHER_WAY, resetApproval: 'ask' })
  fireEvent.click(screen.getByLabelText(ASK_FIRST))
  expect(stop()).toEqual({ resetApproval: null })
})

it('sets and clears the limits of a budget', () => {
  const save = openForm({ budget: { maxConcurrency: 2 } })
  type('Most fresh starts', '0')
  type('Most work at once', '')
  expect(save()).toEqual({ budget: { maxResets: 0 } })
})

it('gives an older host the reason and sends it nothing', () => {
  mocks.capabilities = OLD_HOST
  const save = openForm({ agents: TRIES_ANOTHER_WAY })
  for (const name of [RECOVERY, ASK_FIRST]) {
    expect(screen.getByRole('note', { name })).toHaveTextContent('Update Quirky on the host')
  }
  type('Name', 'New name')
  expect(save()).toEqual({ name: 'New name' })
})

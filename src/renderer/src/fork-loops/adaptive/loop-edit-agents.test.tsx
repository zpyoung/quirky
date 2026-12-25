// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  completeObjective,
  maintainObjective,
  makeAdaptiveLoop
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopObjective } from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopAgentPlan } from '../../../../shared/fork-loops/loop-agent-plan'
import {
  LoopConfigSchema,
  type LoopConfig,
  type LoopEditPatch
} from '../../../../shared/fork-loops/loop-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { LoopEditForm } from '../LoopEditForm'

const BASE = ['loops.v1', 'loops.adaptive.v1', 'loops.budget.v1', 'loops.checkpoints.v1']
const AGENTS = [...BASE, 'loops.agents.v1']
const ROTATION = [...AGENTS, 'loops.agent-rotation.v1']
const GIT = 'repo::/work'
const FOLDER = 'folder:f1'

const mocks = vi.hoisted(() => {
  const state = { capabilities: new Array<string>(), targets: new Array<unknown>() }
  return state
})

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

const PICKS: Record<string, AgentLaunchPick> = {
  codex: { agent: 'codex' },
  'codex high': {
    agent: 'codex',
    overrides: {
      model: 'gpt-5.5',
      optionValues: { effort: 'high', permissionMode: 'plan', fastMode: true },
      agentArgs: '--search'
    }
  },
  gemini: { agent: 'gemini' }
}
vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: (props: {
    ariaLabel: string
    target: unknown
    onValueChange: (pick: AgentLaunchPick) => void
  }) => {
    mocks.targets.push(props.target)
    return (
      <fieldset aria-label={props.ariaLabel}>
        {Object.entries(PICKS).map(([name, pick]) => (
          <button key={name} type="button" onClick={() => props.onValueChange(pick)}>
            {name}
          </button>
        ))}
      </fieldset>
    )
  }
}))

const rotating: LoopAgentPlan = {
  version: 1,
  exploration: 'other-agents',
  pool: [{ id: 'second', agent: 'codex', model: 'gpt-5.5' }],
  maxChanges: 6
}
const reviewing: LoopAgentPlan = {
  version: 1,
  exploration: 'keep-going',
  pool: [],
  maxChanges: 4,
  critic: {
    agent: 'claude',
    model: 'opus',
    artifacts: [
      { id: 'work', kind: 'diff' },
      { id: 'spec', kind: 'text', path: 'docs/spec.md' }
    ],
    maxRounds: 3
  }
}

function openForm(
  config: Partial<LoopConfig> = {},
  {
    worktreeId = GIT,
    objective = completeObjective,
    target
  }: { worktreeId?: string; objective?: LoopObjective; target?: RuntimeClientTarget } = {}
): { save: () => LoopEditPatch } {
  const loop = makeAdaptiveLoop(objective, null, { worktreeId }, { config })
  const patches: LoopEditPatch[] = []
  render(
    <TooltipProvider>
      <LoopEditForm
        loop={loop}
        target={target}
        busy={false}
        onSave={(patchOver) => patches.push(patchOver(loop))}
        onCancel={vi.fn()}
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
  return {
    save: () => {
      fireEvent.click(saveButton())
      expect(patches).toHaveLength(1)
      return patches[0]
    }
  }
}

const saveButton = (): HTMLElement => screen.getByRole('button', { name: 'Save' })
const click = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}
const type = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
const pick = (position: number, name: string): void => {
  fireEvent.click(
    within(screen.getByRole('group', { name: `Agent ${position}` })).getByRole('button', { name })
  )
}
function choose(option: string): void {
  const select = screen
    .getAllByRole('combobox')
    .find((element) => within(element).queryByRole('option', { name: option }))
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error(`no select offers ${option}`)
  }
  const { value } = within(select).getByRole<HTMLOptionElement>('option', { name: option })
  fireEvent.change(select, { target: { value } })
}

beforeEach(() => {
  mocks.capabilities = ROTATION
  mocks.targets = []
})
afterEach(cleanup)

describe('other agents', () => {
  it('saves a level with the agents it may use, and only what the plan can store of each', () => {
    const { save } = openForm()
    choose('Bring in other agents')
    expect(screen.getByRole('alert')).toHaveTextContent('Add at least one other agent.')
    expect(saveButton()).toBeDisabled()

    click('Add agent')
    expect(screen.getByText('Choose an agent in each row, or remove the row.')).toBeInTheDocument()
    pick(1, 'codex high')
    click('Add agent')
    pick(2, 'codex')
    type('Most changes of session, approach or agent', '2')

    expect(save()).toEqual({
      agents: {
        version: 1,
        exploration: 'other-agents',
        pool: [
          { id: 'codex', agent: 'codex', model: 'gpt-5.5', effort: 'high', permissionMode: 'plan' },
          { id: 'codex-2', agent: 'codex' }
        ],
        maxChanges: 2
      }
    })
  })

  it('keeps the member whose settings changed, and starts a new one for another agent', () => {
    const { save } = openForm({
      agents: { ...rotating, pool: [...rotating.pool, { id: 'third', agent: 'claude' }] }
    })
    pick(1, 'codex high')
    pick(2, 'gemini')
    expect(save().agents?.pool.map(({ id, agent }) => ({ id, agent }))).toEqual([
      { id: 'second', agent: 'codex' },
      { id: 'gemini', agent: 'gemini' }
    ])
  })

  it('never gives a new member the id of one that was removed, whose history it would take', () => {
    const { save } = openForm({
      agents: { ...rotating, pool: [{ id: 'codex', agent: 'codex' }] }
    })
    click('Remove Codex')
    click('Add agent')
    pick(1, 'codex')
    expect(save().agents?.pool).toEqual([{ id: 'codex-2', agent: 'codex' }])
  })

  it('keeps the keyboard in the list when the button someone pressed goes away or turns off', () => {
    openForm({
      agents: { ...rotating, pool: [...rotating.pool, { id: 'third', agent: 'claude' }] }
    })
    const press = (name: string): HTMLElement => {
      const button = screen.getByRole('button', { name })
      button.focus()
      fireEvent.click(button)
      return button
    }
    const firstRow = (): HTMLElement =>
      within(screen.getByRole('group', { name: 'Agent 1' })).getByRole('button', { name: 'codex' })
    expect(press('Move Claude up')).toBeDisabled()
    expect(firstRow()).toHaveFocus()
    press('Remove Claude')
    expect(firstRow()).toHaveFocus()
    press('Remove Codex')
    expect(screen.getByRole('button', { name: 'Add agent' })).toHaveFocus()
    expect(press('Add agent')).toHaveFocus()
  })

  it('asks for the interval of a fixed rotation instead of saving agents nobody would use', () => {
    const { save } = openForm()
    click('Add agent')
    pick(1, 'codex')
    expect(screen.getByRole('alert')).toHaveTextContent('These agents are never used.')
    expect(saveButton()).toBeDisabled()
    type('Iterations before the agent changes', '0')
    expect(screen.getByText('Enter a whole number from 1 to 100.')).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    type('Iterations before the agent changes', '3')
    expect(save().agents).toMatchObject({ exploration: 'keep-going', rotateEvery: 3 })
  })

  it('leaves out agents and an interval that the chosen level hides', () => {
    const { save } = openForm({
      agents: { ...rotating, exploration: 'keep-going', rotateEvery: 2 }
    })
    choose('Try a new approach')
    expect(screen.queryByRole('group', { name: 'Agent 1' })).not.toBeInTheDocument()
    const { agents } = save()
    expect(agents).toMatchObject({ exploration: 'new-approach', pool: [] })
    expect(agents).not.toHaveProperty('rotateEvery')
  })

  it('removes the plan once nothing is left of it', () => {
    const { save } = openForm({ agents: rotating })
    choose('Keep going')
    click('Remove Codex')
    expect(save()).toEqual({ agents: null })
  })

  it('says which setting the level needs while that is off', () => {
    openForm({ noProgress: false })
    choose('Try a new approach')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Turn on "Pause after 3 iterations with no changes".'
    )
    expect(saveButton()).toBeDisabled()
    fireEvent.click(screen.getByLabelText('Pause after 3 iterations with no changes'))
    expect(saveButton()).toBeEnabled()
  })

  it("offers the agents of the loop's own host", () => {
    const target = { kind: 'environment', environmentId: 'server-1' } as const
    openForm({ agents: rotating }, { target })
    expect(mocks.targets.at(-1)).toEqual({
      kind: 'runtime',
      environmentId: 'server-1',
      worktreeId: GIT
    })
  })
})

describe('the critic', () => {
  it('reads the changes in Git unless told otherwise, and needs a model', () => {
    const { save } = openForm()
    fireEvent.click(screen.getByRole('switch', { name: 'Independent critic' }))
    expect(screen.getByText('Choose the model that reviews the work.')).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    choose('Opus')
    fireEvent.click(screen.getByLabelText('Output of the checks'))
    const { agents } = save()
    expect(agents?.critic).toEqual({
      agent: 'claude',
      model: 'opus',
      artifacts: [
        { id: 'diff', kind: 'diff' },
        { id: 'test-report', kind: 'test-report' }
      ],
      maxRounds: 3
    })
    expect(LoopConfigSchema.shape.agents.safeParse(agents).success).toBe(true)
  })

  it('asks for files in a folder workspace, which has no changes to show', () => {
    const { save } = openForm({}, { worktreeId: FOLDER })
    fireEvent.click(screen.getByRole('switch', { name: 'Independent critic' }))
    choose('Opus')
    expect(screen.queryByLabelText('The changes')).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    type('Files', 'notes/result.md\n')
    expect(save().agents?.critic?.artifacts).toEqual([
      { id: 'file', kind: 'text', path: 'notes/result.md' }
    ])
  })

  it('keeps the id of evidence that open findings refer to', () => {
    const { save } = openForm({ agents: reviewing })
    type('Files', 'docs/plan.md\ndocs/spec.md')
    expect(save().agents?.critic?.artifacts).toEqual([
      { id: 'work', kind: 'diff' },
      { id: 'file', kind: 'text', path: 'docs/plan.md' },
      { id: 'spec', kind: 'text', path: 'docs/spec.md' }
    ])
  })

  it('is refused for a goal that never finishes', () => {
    openForm({ agents: reviewing }, { objective: maintainObjective })
    type('Most review rounds', '5')
    expect(screen.getByRole('alert')).toHaveTextContent('so it needs a Complete goal')
    expect(saveButton()).toBeDisabled()
  })
})

describe('hosts and settings this form can not fully serve', () => {
  it('names each setting an older host lacks, without a control for it', () => {
    mocks.capabilities = BASE
    openForm()
    const names = ['Exploration level', 'Other agents this loop may use', 'Independent critic']
    for (const name of names) {
      expect(screen.getByRole('note', { name })).toHaveTextContent(/^.*This host/)
    }
    expect(screen.queryByRole('switch', { name: 'Independent critic' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Try a new approach' })).not.toBeInTheDocument()
  })

  it('offers a new approach but no other agents where the host can not hand work over', () => {
    mocks.capabilities = AGENTS
    const { save } = openForm()
    expect(screen.queryByRole('option', { name: 'Bring in other agents' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add agent' })).not.toBeInTheDocument()
    expect(screen.getByRole('note', { name: 'Other agents this loop may use' })).toHaveTextContent(
      'The loop uses the agent you chose.'
    )
    choose('Try a new approach')
    expect(save().agents).toMatchObject({ exploration: 'new-approach', pool: [], maxChanges: 4 })
  })

  it('leaves a plan from a newer Quirky as it is', () => {
    const newer = { ...rotating, version: 2 }
    const config = {}
    Object.assign(config, { agents: newer })
    const { save } = openForm(config)
    expect(
      screen.getByText(/^This version of Quirky can't show this loop's agent settings/)
    ).toBeInTheDocument()
    type('Name', 'Renamed')
    expect(save()).toEqual({ name: 'Renamed' })
  })

  it('saves another setting beside a plan the host can not act on, but no edit that breaks one', () => {
    mocks.capabilities = AGENTS
    const { save } = openForm({ agents: rotating })
    type('Name', 'Renamed')
    expect(save()).toEqual({ name: 'Renamed' })
    cleanup()
    mocks.capabilities = ROTATION
    openForm({ agents: rotating })
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Pause after 3 iterations with no changes' })
    )
    expect(saveButton()).toBeDisabled()
  })

  it('does not count a plan as changed when another setting is edited', () => {
    const { save } = openForm({ agents: { ...rotating, critic: reviewing.critic } })
    type('Name', 'Renamed')
    expect(save()).toEqual({ name: 'Renamed' })
  })
})

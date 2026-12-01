// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrainstormStep } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import type { RenderItemOf } from '../chat-turns'
import { activateAndRevealWorktree } from '@/lib/worktree-activation'
import { BrainstormStepBlock } from './BrainstormStepBlock'
import {
  brainstormEnv,
  brainstormState,
  fakeActions,
  openStepEntry,
  WithBrainstorm
} from './brainstorm-env.test-fixture'

vi.mock('../markdown', () => ({
  ChatMarkdown: ({ text }: { text: string }) => <p>{text}</p>
}))
vi.mock('../panels/view-render/HtmlFrame', () => ({
  HtmlFrame: ({ title }: { title: string }) => <div data-testid="html-frame">{title}</div>
}))
vi.mock('@/lib/worktree-activation', () => ({ activateAndRevealWorktree: vi.fn() }))

afterEach(cleanup)

const common = { v: 1 as const, stage: 'questions' as const }

function renderStep(
  step: BrainstormStep,
  env = brainstormEnv(),
  state: 'open' | 'answered' = 'open',
  answer?: RenderItemOf<'brainstorm-step'>['body']['answer']
) {
  const entry = openStepEntry('0001', step)
  const item: RenderItemOf<'brainstorm-step'> = {
    itemId: entry.itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: { ...entry.body, state, ...(answer ? { answer } : {}) }
  }
  return render(
    <WithBrainstorm env={env}>
      <BrainstormStepBlock item={item} />
    </WithBrainstorm>
  )
}

const questions: BrainstormStep = {
  ...common,
  kind: 'questions',
  title: 'Layout style',
  questions: [
    {
      id: 'columns',
      type: 'single',
      prompt: 'Which columns?',
      recommended: 'visible',
      options: [
        { id: 'visible', label: 'Visible columns', preview_html: '<p>preview</p>' },
        { id: 'all', label: 'Every field' }
      ]
    },
    { id: 'filename', type: 'text', prompt: 'How is the file named?' }
  ]
}

describe('open step cards', () => {
  it('submits the picked option and logs the untouched question as skipped', async () => {
    const actions = fakeActions()
    renderStep(questions, brainstormEnv({ actions }))
    fireEvent.click(screen.getByRole('button', { name: /Visible columns/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() =>
      expect(actions.submit).toHaveBeenCalledWith('0001', {
        kind: 'questions',
        answers: { columns: { selected: ['visible'] }, filename: { skipped: true } }
      })
    )
  })

  it('shows an option preview only in a frame, once asked for', () => {
    renderStep(questions)
    fireEvent.click(screen.getByRole('button', { name: 'Show previews' }))
    expect(screen.getByTestId('html-frame').textContent).toBe('Preview of Visible columns')
  })

  it('saves a draft after typing and restores one the host holds', async () => {
    vi.useFakeTimers()
    try {
      const actions = fakeActions({
        readDraft: vi.fn(async () => ({
          kind: 'questions',
          answers: { filename: { text: 'run.csv' } },
          comment: 'ignored'
        }))
      })
      renderStep(questions, brainstormEnv({ actions }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /file named/ }).value).toBe(
        'run.csv'
      )
      fireEvent.click(screen.getByRole('button', { name: /Every field/ }))
      expect(actions.saveDraft).not.toHaveBeenCalled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700)
      })
      expect(actions.saveDraft).toHaveBeenCalledWith('0001', {
        kind: 'questions',
        answers: { columns: { selected: ['all'] }, filename: { text: 'run.csv' } }
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a stored draft whose kind is not the step kind', async () => {
    const actions = fakeActions({
      readDraft: vi.fn(async () => ({
        kind: 'approaches',
        answers: { filename: { text: 'run.csv' } }
      }))
    })
    renderStep(questions, brainstormEnv({ actions }))
    await waitFor(() => expect(actions.readDraft).toHaveBeenCalled())
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /file named/ }).value).toBe('')
  })

  it('submits the approach that was picked with its comment', async () => {
    const actions = fakeActions()
    renderStep(
      {
        ...common,
        kind: 'approaches',
        stage: 'approaches',
        title: 'How to build it',
        approaches: [
          {
            id: 'client',
            title: 'Client-side',
            summary_md: 'a',
            recommended: true,
            pros: [],
            cons: [],
            sources: []
          },
          {
            id: 'daemon',
            title: 'Daemon writes',
            summary_md: 'b',
            recommended: false,
            pros: [],
            cons: [],
            sources: []
          }
        ]
      },
      brainstormEnv({ actions })
    )
    expect(screen.getByRole('button', { name: 'Pick' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /Daemon writes/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment (optional)' }), {
      target: { value: 'remote hosts' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }))
    await waitFor(() =>
      expect(actions.submit).toHaveBeenCalledWith('0001', {
        kind: 'approaches',
        pick: 'daemon',
        comment: 'remote hosts'
      })
    )
  })

  it('answers a design section with a verdict', async () => {
    const actions = fakeActions()
    renderStep(
      {
        ...common,
        kind: 'design-section',
        stage: 'design',
        title: 'Behavior',
        index: 2,
        total: 5,
        sections: [{ id: 'behavior', title: 'Behavior', body_md: 'Export sits in the header.' }]
      },
      brainstormEnv({ actions })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Needs changes' }))
    await waitFor(() =>
      expect(actions.submit).toHaveBeenCalledWith('0001', {
        kind: 'design-section',
        verdict: 'needs-changes'
      })
    )
  })

  it('confirms or cancels a change through confirmEdit, not submit', async () => {
    const actions = fakeActions()
    renderStep(
      {
        ...common,
        kind: 'edit-card',
        title: 'Change Columns',
        decision_id: 'columns',
        from: 'Visible columns',
        to: 'Every field',
        invalidates: [{ label: 'Approach pick' }],
        origin: 'rail'
      },
      brainstormEnv({ actions })
    )
    expect(screen.getByText('Approach pick')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }))
    await waitFor(() => expect(actions.confirmEdit).toHaveBeenCalledWith('0001', 'confirm'))
    expect(actions.submit).not.toHaveBeenCalled()
  })
})

describe('hand-off card', () => {
  const handOff: BrainstormStep = {
    ...common,
    kind: 'hand-off',
    stage: 'hand-off',
    title: 'Hand off',
    choices: [
      { id: 'a', label: 'a', description: 'a', recommended: true },
      { id: 'b', label: 'b', description: 'b', recommended: false }
    ]
  }

  it('offers the worktree and quirk processes in a git workspace whose agent has quirk', async () => {
    const actions = fakeActions()
    renderStep(handOff, brainstormEnv({ actions }))
    expect(screen.getByRole('radio', { name: /New worktree/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /executing-plans/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }))
    await waitFor(() =>
      expect(actions.submit).toHaveBeenCalledWith('0001', {
        kind: 'hand-off',
        where: 'worktree',
        process: 'executing-plans'
      })
    )
  })

  it('hides the worktree in a folder workspace and the quirk processes without quirk', async () => {
    const actions = fakeActions()
    renderStep(
      handOff,
      brainstormEnv({
        actions,
        state: brainstormState({ workspaceKind: 'folder', agentHasQuirk: false })
      })
    )
    expect(screen.queryByRole('radio', { name: /New worktree/ })).toBeNull()
    expect(screen.queryByRole('radio', { name: /SDD/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start implementation' }))
    await waitFor(() =>
      expect(actions.submit).toHaveBeenCalledWith('0001', {
        kind: 'hand-off',
        where: 'here',
        process: 'from-spec'
      })
    )
  })
})

describe('handed-off card', () => {
  const handOffStep: BrainstormStep = {
    ...common,
    kind: 'hand-off',
    stage: 'hand-off',
    title: 'Hand off',
    choices: [
      { id: 'worktree', label: 'New worktree', description: 'Isolated copy', recommended: true },
      { id: 'here', label: 'This chat', description: 'Same checkout', recommended: false }
    ]
  }
  const answeredHandOff = {
    kind: 'hand-off' as const,
    where: 'worktree' as const,
    process: 'sdd' as const
  }

  it('links the worktree from the hand-off state with no done step', () => {
    renderStep(
      handOffStep,
      brainstormEnv({
        state: brainstormState({
          handedOff: { where: 'worktree', worktreeId: 'repo::/wt' },
          done: true
        })
      }),
      'answered',
      answeredHandOff
    )
    expect(document.body.textContent).toContain(
      'Claude Code is implementing the spec in the new worktree.'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open the new worktree' }))
    expect(activateAndRevealWorktree).toHaveBeenCalledWith('repo::/wt')
  })

  it('shows the card without a link when implementation continues in this chat', () => {
    renderStep(
      handOffStep,
      brainstormEnv({ state: brainstormState({ handedOff: { where: 'here' }, done: true }) }),
      'answered',
      { ...answeredHandOff, where: 'here' }
    )
    expect(document.body.textContent).toContain(
      'Claude Code is implementing the spec in this chat.'
    )
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('answered and unreadable steps', () => {
  it('collapses an answered step to one line with its answer', () => {
    renderStep(questions, brainstormEnv(), 'answered', {
      kind: 'questions',
      answers: { columns: { selected: ['visible'] }, filename: { skipped: true } }
    })
    expect(document.body.textContent).toContain('Layout style · Visible columns · 1 skipped')
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull()
  })

  it('draws a plain row for a step this build cannot read', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step kind from a newer build, which the journal accepts and validation refuses.
    renderStep({ kind: 'sketch', title: 'Sketch' } as unknown as BrainstormStep)
    expect(screen.getByText('Brainstorm: 0001')).toBeTruthy()
  })
})

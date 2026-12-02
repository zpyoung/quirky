// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrainstormSpecReviewView } from './BrainstormSpecReviewView'
import { BrainstormUxReviewView } from './BrainstormUxReviewView'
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
  HtmlFrame: ({
    html,
    onPoint
  }: {
    html: string
    onPoint?: (point: { xPct: number; yPct: number }) => void
  }) => (
    <button
      type="button"
      data-testid="mock-frame"
      data-html={html}
      onClick={() => onPoint?.({ xPct: 30, yPct: 40 })}
    >
      frame
    </button>
  )
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

afterEach(cleanup)

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('expected a value')
  }
  return value
}

const mockReview = openStepEntry('0004', {
  v: 1,
  kind: 'mock-review',
  stage: 'ux-review',
  title: 'UX review',
  version: 1,
  changed: { summary: 'Export moved', blocks: ['export-button'] }
})

const screens = {
  screens: [
    { id: 'results', title: 'Test results', states: ['default', 'empty'] },
    { id: 'save', title: 'Save dialog', states: ['default'] }
  ]
}

function uxEnv(actions = fakeActions()) {
  return brainstormEnv({
    actions: {
      ...actions,
      readMock: vi.fn(async () => ({ html: '<main data-screen="results"></main>', screens }))
    },
    state: brainstormState({ mocks: [{ version: 1, screens: 2, states: 3, gaps: 0 }] }),
    steps: [mockReview],
    openStep: mockReview
  })
}

describe('BrainstormUxReviewView', () => {
  it('turns a click in Comment mode into a pin comment on the mock block id', async () => {
    const env = uxEnv()
    render(
      <WithBrainstorm env={env}>
        <BrainstormUxReviewView stepId="0004" onClose={vi.fn()} />
      </WithBrainstorm>
    )
    await screen.findByTestId('mock-frame')
    fireEvent.click(screen.getByRole('radio', { name: 'Comment' }))
    fireEvent.click(screen.getByTestId('mock-frame'))
    fireEvent.change(screen.getByRole('textbox', { name: 'What looks off here?' }), {
      target: { value: 'move Export into the menu' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add pin' }))
    await waitFor(() =>
      expect(env.actions.comment).toHaveBeenCalledWith(
        'mock:v1/results/default/frame/x30-y40',
        'move Export into the menu'
      )
    )
  })

  it('does not pin in Interact mode', async () => {
    render(
      <WithBrainstorm env={uxEnv()}>
        <BrainstormUxReviewView stepId="0004" onClose={vi.fn()} />
      </WithBrainstorm>
    )
    const frame = await screen.findByTestId('mock-frame')
    fireEvent.click(frame)
    expect(screen.queryByRole('button', { name: 'Add pin' })).toBeNull()
  })

  it('submits the verdict as a mock-review answer with the screens visited', async () => {
    const onClose = vi.fn()
    const env = uxEnv()
    render(
      <WithBrainstorm env={env}>
        <BrainstormUxReviewView stepId="0004" onClose={onClose} />
      </WithBrainstorm>
    )
    await screen.findByTestId('mock-frame')
    fireEvent.click(required(screen.getAllByRole('button', { name: 'default' })[1]))
    fireEvent.click(screen.getByRole('button', { name: 'Needs changes' }))
    await waitFor(() =>
      expect(env.actions.submit).toHaveBeenCalledWith('0004', {
        kind: 'mock-review',
        verdict: 'needs-changes',
        visited: expect.arrayContaining(['results', 'save'])
      })
    )
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('outlines the changed blocks only while Show changes is on', async () => {
    render(
      <WithBrainstorm env={uxEnv()}>
        <BrainstormUxReviewView stepId="0004" onClose={vi.fn()} />
      </WithBrainstorm>
    )
    const frame = await screen.findByTestId('mock-frame')
    expect(frame.getAttribute('data-html')).not.toContain('export-button')
    fireEvent.click(screen.getByRole('switch', { name: 'Show changes' }))
    expect(screen.getByTestId('mock-frame').getAttribute('data-html')).toContain(
      '[data-pin="export-button"]'
    )
  })
})

describe('BrainstormSpecReviewView', () => {
  const specStep = openStepEntry('0009', {
    v: 1,
    kind: 'spec-review',
    stage: 'spec',
    title: 'Spec review',
    format: 'markdown',
    sections: [{ id: 'model', title: 'Conceptual model', body_md: 'x' }]
  })

  it('splits the spec file into sections with a thread each and signs off', async () => {
    const actions = fakeActions({
      readSpec: vi.fn(async () => ({
        markdown:
          '# CSV export\n\n## Conceptual model\nExport writes rows.\n\n## Decisions locked\nTwelve.',
        path: '.quirky/brainstorms/csv-export/logic.md'
      }))
    })
    const env = brainstormEnv({ actions, steps: [specStep], openStep: specStep })
    render(
      <WithBrainstorm env={env}>
        <BrainstormSpecReviewView stepId="0009" onClose={vi.fn()} />
      </WithBrainstorm>
    )
    await screen.findByText('Decisions locked')
    expect(document.querySelectorAll('[data-brainstorm-spec-section]')).toHaveLength(2)
    fireEvent.click(required(screen.getAllByRole('button', { name: 'Comment' })[0]))
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a comment' }), {
      target: { value: 'say retries are rows' }
    })
    const thread = required(
      document.querySelector<HTMLElement>('[data-brainstorm-thread-body="spec:model"]')
    )
    fireEvent.click(within(thread).getByRole('button', { name: 'Comment' }))
    await waitFor(() =>
      expect(actions.comment).toHaveBeenCalledWith('spec:model', 'say retries are rows', undefined)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sign off' }))
    await waitFor(() =>
      expect(actions.submit).toHaveBeenCalledWith('0009', {
        kind: 'spec-review',
        verdict: 'sign-off'
      })
    )
  })
})

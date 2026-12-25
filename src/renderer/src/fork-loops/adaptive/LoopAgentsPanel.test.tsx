// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  makeAdaptiveLoop
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { LOOPS_AGENTS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import type { LoopAgentPlan } from '../../../../shared/fork-loops/loop-agent-plan'
import type {
  LoopAgentChangeView,
  LoopAgentSessionView,
  LoopAgentsReport,
  LoopAgentsSummary
} from '../../../../shared/fork-loops/loop-agent-report'
import type { LoopFinding } from '../../../../shared/fork-loops/loop-finding'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { LOCAL_LOOP_HOST, type LoopHost } from '../loop-host'
import { LoopAgentsPanel } from './LoopAgentsPanel'

const HOST = [LOOPS_AGENTS_RUNTIME_CAPABILITY]
const agents = vi.fn<() => Promise<LoopAgentsReport>>()
const dismissFinding = vi.fn<() => Promise<LoopAgentsReport>>()

const plan: LoopAgentPlan = {
  version: 1,
  exploration: 'other-agents',
  pool: [
    { id: 'codex', agent: 'codex', model: 'gpt-5.5' },
    { id: 'gemini', agent: 'gemini' }
  ],
  maxChanges: 4,
  critic: {
    agent: 'claude',
    model: 'opus',
    artifacts: [{ id: 'work', kind: 'diff' }],
    maxRounds: 3
  }
}

const summary: LoopAgentsSummary = {
  level: 'other-agents',
  builder: { member: 'codex', agent: 'codex', model: 'gpt-5.5', isMain: false, sinceIteration: 7 },
  changesUsed: 3,
  maxChanges: 4,
  changing: null,
  next: null,
  lastChange: { step: 'rotate', from: 'main', to: 'codex', trigger: 'stalled', at: 100 },
  openFindings: 0
}

function session(overrides: Partial<LoopAgentSessionView>): LoopAgentSessionView {
  return {
    seq: 1,
    member: 'main',
    agent: 'claude',
    model: null,
    effort: null,
    permission: null,
    state: 'released',
    detail: null,
    startedAt: 1,
    endedAt: null,
    ...overrides
  }
}

function change(overrides: Partial<LoopAgentChangeView> = {}): LoopAgentChangeView {
  return {
    seq: 1,
    step: 'rotate',
    from: 'main',
    to: 'codex',
    trigger: { kind: 'stalled', attempts: [{ n: 5, attempt: 0 }], signals: [] },
    skipped: [],
    state: 'done',
    detail: null,
    outcome: 'none-yet',
    afterIteration: 6,
    at: 100,
    endedAt: 110,
    ...overrides
  }
}

function finding(overrides: Partial<LoopFinding> = {}): LoopFinding {
  return {
    id: 'finding-1',
    scope: 'loop',
    objectiveRevision: 1,
    raised: { review: 1, subject: 'digest', n: 6, attempt: 0, builderSession: 1 },
    claim: 'The parser drops trailing commas.',
    requirement: 'Keep every token.',
    artifact: 'work',
    quote: '-  tokens.push(comma)',
    state: 'open',
    closed: null,
    ...overrides
  }
}

function report(overrides: Partial<LoopAgentsReport> = {}): LoopAgentsReport {
  return {
    plan,
    summary,
    members: [],
    sessions: [],
    changes: [],
    reviews: [],
    findings: [],
    ...overrides
  }
}

function renderPanel({
  loop = {},
  now = {},
  host = LOCAL_LOOP_HOST,
  capabilities = HOST
}: {
  loop?: Partial<LoopSnapshot>
  now?: Partial<LoopAgentsSummary>
  host?: LoopHost
  capabilities?: readonly string[] | null
} = {}): void {
  render(
    <LoopAgentsPanel
      loop={makeAdaptiveLoop(completeObjective, null, loop, { config: { agents: plan } })}
      summary={{ ...summary, ...now }}
      host={host}
      capabilities={capabilities}
    />
  )
}

const facts = (): Record<string, string> => {
  const values = screen.getAllByRole('definition').map(({ textContent }) => textContent ?? '')
  return Object.fromEntries(
    screen.getAllByRole('term').map(({ textContent }, index) => [textContent ?? '', values[index]])
  )
}
const openDetails = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Changes and findings' }))
}
const items = async (group: string): Promise<string[]> => {
  const list = within(await screen.findByRole('region', { name: group })).getAllByRole('list')[0]
  return Array.from(list.children, ({ textContent }) => textContent ?? '')
}

let previousApi: unknown
beforeEach(() => {
  previousApi = window.api
  agents.mockReset().mockResolvedValue(report())
  dismissFinding.mockReset().mockResolvedValue(report())
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { agents, dismissFinding } }
  })
})
afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
})

describe('who works now', () => {
  it('names the agent, the model it was asked to use, and why it works', () => {
    renderPanel()
    expect(facts()).toEqual({
      'Works on it': 'Codex · gpt-5.5 requested · since iteration 7',
      Why: 'Claude hands over to Codex, because progress had stalled',
      'Changes used': '3 of 4'
    })
  })

  it('says what comes next, and that a loop without options left pauses', () => {
    const stalled = {
      kind: 'if-stalled',
      step: 'rotate',
      to: 'gemini',
      afterIterations: 2
    } as const
    renderPanel({ now: { next: stalled } })
    expect(facts().Next).toBe('If the next 2 iterations bring no improvement: Gemini takes over')
    cleanup()
    renderPanel({
      now: {
        next: {
          kind: 'pause',
          cause: 'if-stalled',
          detail: 'changes-used-up',
          afterIterations: 1
        }
      }
    })
    expect(facts().Next).toBe(
      'If the next iteration brings no improvement: the loop pauses, because every allowed change is used'
    )
  })

  it('announces a change in progress instead of the next one', () => {
    renderPanel({
      now: {
        changing: { step: 'rotate', to: 'gemini', waitingFor: 'person' },
        next: { kind: 'review' }
      }
    })
    expect(screen.getByRole('status')).toHaveTextContent(
      'Gemini needs an answer in its tab before it can start.'
    )
    expect(facts()).not.toHaveProperty('Next')
  })

  it('asks nothing of a host that can not say more', () => {
    renderPanel({ capabilities: ['loops.v1'] })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(agents).not.toHaveBeenCalled()
  })
})

describe('changes', () => {
  it('shows the newest change first, with its result and every option passed over', async () => {
    agents.mockResolvedValue(
      report({
        sessions: [
          session({}),
          session({ seq: 2, member: 'codex', agent: 'codex', startedAt: 105 })
        ],
        changes: [
          change({
            step: 'reset',
            to: 'main',
            outcome: 'no-improvement',
            afterIteration: 3,
            at: 50
          }),
          change({
            seq: 2,
            skipped: [
              { step: 'reset', reason: 'already-tried' },
              { step: 'rotate', member: 'gemini', reason: 'not-installed' }
            ]
          })
        ],
        members: [
          {
            id: 'gemini',
            agent: 'gemini',
            model: null,
            effort: null,
            permission: null,
            eligibility: { eligible: false, reasons: ['not-installed'] }
          }
        ]
      })
    )
    renderPanel()
    openDetails()
    const [newest, oldest] = await items('Changes')
    expect(newest).toContain(
      'After iteration 6: Claude hands over to Codex, because progress had stalled'
    )
    expect(newest).toContain('No improvement yet')
    expect(newest).toContain('New session: Already tried')
    expect(newest).toContain('Gemini: Not installed on this host')
    expect(oldest).toContain('After iteration 3: Claude starts a new session')
  })

  it('never calls a change a success before it was measured', async () => {
    agents.mockResolvedValue(
      report({
        changes: [
          change({ outcome: null }),
          change({ seq: 2, state: 'failed', outcome: null, detail: 'did-not-start' }),
          change({ seq: 3, state: 'failed', outcome: null, detail: 'spawn codex ENOENT' }),
          change({ seq: 4, state: 'failed', outcome: null, detail: 'host-went-to-sleep' })
        ]
      })
    )
    renderPanel()
    openDetails()
    const [newer, raw, known, unmeasured] = await items('Changes')
    expect(unmeasured).toContain('Not measured')
    expect(known).toContain("The new agent didn't start.")
    expect(raw).toContain('spawn codex ENOENT')
    expect(newer).toContain('host went to sleep')
  })

  it('names who worked then, after the member was given another agent', async () => {
    agents.mockResolvedValue(
      report({
        sessions: [
          session({}),
          session({ seq: 2, member: 'codex', agent: 'opencode', startedAt: 105 })
        ],
        members: [
          {
            id: 'codex',
            agent: 'codex',
            model: null,
            effort: null,
            permission: null,
            eligibility: { eligible: true, notes: [] }
          }
        ],
        changes: [change()]
      })
    )
    renderPanel()
    openDetails()
    expect((await items('Changes'))[0]).toContain('Claude hands over to OpenCode')
  })
})

describe('why no other agent can take over', () => {
  it('opens on that pause and lists every reason of each agent', async () => {
    const other = { effort: null, permission: null } as const
    agents.mockResolvedValue(
      report({
        members: [
          {
            ...other,
            id: 'codex',
            agent: 'codex',
            model: 'gpt-5.5',
            eligibility: { eligible: false, reasons: ['turned-off', 'model-not-accepted'] }
          },
          {
            ...other,
            id: 'gemini',
            agent: 'gemini',
            model: 'pro',
            eligibility: { eligible: true, notes: ['model-not-confirmed'] }
          }
        ]
      })
    )
    renderPanel({ loop: { state: 'paused', pauseDetail: 'no-eligible-agent' } })
    const [codex, gemini] = await items('Agents this loop may use')
    expect(codex).toContain("Turned off in Settings. Codex doesn't accept gpt-5.5")
    expect(gemini).toContain("pro hasn't been confirmed yet")
  })
})

describe('findings', () => {
  const open = finding()

  it('sends the reason a person gives, then reads the findings again', async () => {
    agents.mockResolvedValueOnce(report({ findings: [open] }))
    agents.mockResolvedValue(
      report({
        findings: [
          finding({
            state: 'dismissed',
            closed: { by: { person: true, reason: 'Out of scope' }, at: 9 }
          })
        ]
      })
    )
    renderPanel({ now: { openFindings: 1 } })
    openDetails()
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    const confirm = screen.getByRole('button', { name: 'Dismiss finding' })
    const reason = screen.getByLabelText('Why this should not hold the work back')
    expect(confirm).toBeDisabled()
    fireEvent.change(reason, { target: { value: '   ' } })
    expect(confirm).toBeDisabled()
    fireEvent.change(reason, { target: { value: ' Out of scope ' } })
    fireEvent.click(confirm)

    expect(await screen.findByText(/Dismissed: Out of scope/)).toBeInTheDocument()
    expect(dismissFinding).toHaveBeenCalledExactlyOnceWith({
      loopId: 'loop-1',
      findingId: 'finding-1',
      reason: 'Out of scope'
    })
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })

  it('keeps the keyboard focus while a finding is dismissed or left alone', async () => {
    agents.mockResolvedValue(report({ findings: [open] }))
    renderPanel()
    openDetails()
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(screen.getByLabelText('Why this should not hold the work back')).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
  })

  it('keeps the finding open and says why when the host refuses', async () => {
    agents.mockResolvedValue(report({ findings: [open] }))
    dismissFinding.mockRejectedValue(new Error('Only a person can dismiss a finding.'))
    renderPanel()
    openDetails()
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
    fireEvent.change(screen.getByLabelText('Why this should not hold the work back'), {
      target: { value: 'Not needed' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss finding' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only a person can dismiss a finding.'
    )
    expect(screen.getByText(/The changes · Iteration 6 · Open/)).toBeInTheDocument()
  })

  it('offers no answer for a finding about an earlier goal', async () => {
    agents.mockResolvedValue(report({ findings: [open] }))
    renderPanel({ loop: { objective: { revision: 2 } } })
    openDetails()
    expect(await screen.findByText(/About an earlier goal/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })

  it('keeps the findings on screen without contact, but sends no answer', async () => {
    agents.mockResolvedValue(report({ findings: [open] }))
    const loop = makeAdaptiveLoop(completeObjective, null)
    const panel = (host: LoopHost): React.JSX.Element => (
      <LoopAgentsPanel loop={loop} summary={summary} host={host} capabilities={HOST} />
    )
    const { rerender } = render(panel(LOCAL_LOOP_HOST))
    openDetails()
    expect(await screen.findByRole('button', { name: 'Dismiss' })).toBeEnabled()
    rerender(panel({ ...LOCAL_LOOP_HOST, blocked: 'host-lost' }))
    expect(screen.getByText('The parser drops trailing commas.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeDisabled()
  })

  it('shows a review nobody could read as no answer, never as a clear one', async () => {
    agents.mockResolvedValue(
      report({
        reviews: [
          {
            review: 2,
            n: 6,
            attempt: 0,
            result: 'unknown',
            reason: 'its answer could not be read',
            critic: { agent: 'claude', model: 'opus', reportedModel: null },
            unsupported: [{ claim: 'It is slow.', artifact: 'work' }],
            at: 5
          }
        ]
      })
    )
    renderPanel({ loop: { state: 'paused', pauseDetail: 'critic-unavailable' } })
    const [review] = await items('Reviews')
    expect(review).toContain('Review 2, iteration 6: No usable answer')
    expect(review).toContain('its answer could not be read')
    expect(review).toContain("1 objection wasn't counted")
    await waitFor(() => expect(agents).toHaveBeenCalledTimes(1))
  })
})

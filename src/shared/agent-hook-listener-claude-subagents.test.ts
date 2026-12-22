import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearClaudeAnsweredQuestionWait,
  markClaudeLeadTurnInterrupted,
  seedClaudeSubagentRosterFromSnapshots
} from './agent-hook-listener/providers/claude-roster-state'
import { clearPaneCacheState } from './agent-hook-listener/listener-state'
import { makePaneKey } from './stable-pane-id'
import { hookPane, PANE_KEY } from './agent-hook-listener-test-harness'

let pane: ReturnType<typeof hookPane>

beforeEach(() => {
  pane = hookPane('claude')
})

const send = (payload: Record<string, unknown>) => pane.post(payload)
const claude = (payload: Record<string, unknown>) => pane.post(payload)?.payload
const prompt = (text: string) => claude({ hook_event_name: 'UserPromptSubmit', prompt: text })
const start = (agent_id: string, agent_type?: string) =>
  claude({ hook_event_name: 'SubagentStart', agent_id, agent_type })
const subagentStop = (agent_id: string) => claude({ hook_event_name: 'SubagentStop', agent_id })
const stop = (extra: Record<string, unknown> = {}) => claude({ hook_event_name: 'Stop', ...extra })
const teammateIdle = (teammate_name: string) =>
  claude({ hook_event_name: 'TeammateIdle', teammate_name, team_name: 'session-x' })
const running = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'subagent',
  status: 'running',
  ...extra
})
const teammateTask = { id: 'tlkjjs0jv', type: 'teammate', status: 'running' }
const toolEvent = (
  hook_event_name: string,
  tool_name: string,
  tool_input: Record<string, unknown>,
  extra: Record<string, unknown> = {}
) => claude({ hook_event_name, tool_name, tool_input, ...extra })
const askQuestion = (question: string, extra: Record<string, unknown> = {}) =>
  toolEvent(
    'PreToolUse',
    'AskUserQuestion',
    { questions: [{ question, options: ['a', 'b'] }] },
    extra
  )
const seed = (child: {
  id: string
  state?: 'working' | 'idle'
  startedAt?: number
  agentType?: string
}) =>
  seedClaudeSubagentRosterFromSnapshots(pane.state, PANE_KEY, [
    { state: 'working', startedAt: 100, ...child }
  ])
const rosterSize = () => pane.state.claudeSubagentRosterByPaneKey.size
const row = (id: string, state?: string) => expect.objectContaining(state ? { id, state } : { id })

describe('claude subagent tracking', () => {
  it('keeps Stop as done when background_tasks is empty', () => {
    prompt('ship it')
    const done = stop({ background_tasks: [] })
    expect(done?.state).toBe('done')
    expect(done?.subagents).toBeUndefined()
    expect(done?.turnCompletedAt).toBeUndefined()
  })

  it('stamps turnCompletedAt on a gated lead Stop and repeats it on the all-clear', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_700_000_005_000)
      prompt('review the PR')
      start('a1', 'general-purpose')
      const gated = stop({
        last_assistant_message: 'Which cells need hand-verification?',
        background_tasks: [
          running('a1', { description: 'Review loop', agent_type: 'general-purpose' })
        ]
      })
      expect(gated).toMatchObject({
        state: 'working',
        turnCompletedAt: 1_700_000_005_000,
        lastAssistantMessage: 'Which cells need hand-verification?'
      })

      vi.setSystemTime(1_700_000_055_000)
      expect(subagentStop('a1')).toMatchObject({
        state: 'done',
        turnCompletedAt: 1_700_000_005_000
      })

      prompt('next turn')
      const next = stop({ background_tasks: [] })
      expect(next?.state).toBe('done')
      expect(next?.turnCompletedAt).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not stamp an interrupted Stop even while a child still gates the pane', () => {
    prompt('review the PR')
    start('a1', 'general-purpose')
    const gated = stop({ is_interrupt: true, background_tasks: [running('a1')] })
    expect(gated?.state).toBe('working')
    expect(gated?.turnCompletedAt).toBeUndefined()
  })

  it.each([
    {
      label: 'a running shell task',
      eventName: 'Stop',
      payload: { background_tasks: [{ id: 'shell-1', type: 'shell', status: 'running' }] }
    },
    {
      label: 'a pending session cron',
      eventName: 'StopFailure',
      payload: { session_crons: [{ id: 'cron-1' }] }
    }
  ])(
    'reports Stop as working for $label without adding a subagent row',
    ({ eventName, payload }) => {
      prompt('run in background')
      const gated = claude({ hook_event_name: eventName, ...payload })
      expect(gated?.state).toBe('working')
      expect(gated?.subagents).toBeUndefined()
    }
  )

  it('reports Stop as working while a background subagent is still running', () => {
    prompt('review the PR')
    start('a1', 'general-purpose')
    const gated = stop({
      background_tasks: [
        running('a1', { description: 'Review loop', agent_type: 'general-purpose' })
      ]
    })
    expect(gated?.state).toBe('working')
    expect(gated?.subagents).toEqual([
      {
        id: 'a1',
        state: 'working',
        startedAt: expect.any(Number),
        agentType: 'general-purpose',
        description: 'Review loop'
      }
    ])

    // Why: the child finishing wakes the lead; its final Stop reports an
    // empty roster and the pane resolves to done with no child rows left.
    subagentStop('a1')
    const final = stop({ background_tasks: [] })
    expect(final?.state).toBe('done')
    expect(final?.subagents).toBeUndefined()
  })

  it('emits a status refresh with the lead state on subagent lifecycle events', () => {
    prompt('kick off reviewers')
    stop({ background_tasks: [] })

    const spawned = start('r1', 'code-reviewer')
    // Why: lead already stopped, but a live child means the pane is working.
    expect(spawned).toMatchObject({ state: 'working', prompt: 'kick off reviewers' })
    expect(spawned?.subagents).toEqual([
      {
        id: 'r1',
        state: 'working',
        startedAt: expect.any(Number),
        agentType: 'code-reviewer',
        description: undefined
      }
    ])

    const stopped = subagentStop('r1')
    expect(stopped?.state).toBe('done')
    // Why: a finished one-shot leaves the sidebar instead of squatting as a
    // permanent idle row for the rest of the session.
    expect(stopped?.subagents).toBeUndefined()
  })

  it('keeps gating on tracked children when background_tasks is absent (older Claude)', () => {
    start('a1', 'general-purpose')
    const gated = stop()
    expect(gated?.state).toBe('working')
    expect(gated?.subagents).toEqual([row('a1')])
  })

  it('marks subagent-origin tool events as child activity without adopting them as lead state', () => {
    prompt('go')
    stop({ background_tasks: [] })

    // Why: hook events from inside a subagent carry agent_id; they must keep
    // the child row live but not overwrite what the lead was last doing.
    const childTool = toolEvent(
      'PreToolUse',
      'Bash',
      { command: 'pnpm test' },
      { agent_id: 'a9', agent_type: 'general-purpose' }
    )
    expect(childTool?.state).toBe('working')
    expect(childTool?.subagents).toEqual([row('a9', 'working')])

    // Why: the lead's own last state was done, so with no working children
    // the pane settles back to done rather than a phantom working spinner.
    expect(subagentStop('a9')?.state).toBe('done')
  })

  it('does not mint rows for agent-hook runs on the lead or inside a subagent', () => {
    prompt('go')
    const hookRead = (extra: Record<string, unknown>) =>
      toolEvent('PreToolUse', 'Read', { file_path: '/tmp/README.md' }, extra)
    // Why: payloads captured from Claude Code 2.1.310; a hook run inside a subagent inherits its agent_type.
    const leadHook = hookRead({ agent_id: 'hook-agent-f91f48da-b4db-45e3-a8a1-3debdaa4f2f5' })
    expect(leadHook?.state).toBe('working')
    expect(leadHook?.subagents ?? []).toEqual([])

    start('aa34e9e23451d1f6b', 'general-purpose')
    const childHook = hookRead({
      agent_id: 'hook-agent-5179ea04-58c0-440a-b861-04ead9f87aaa',
      agent_type: 'general-purpose'
    })
    expect(childHook?.subagents).toEqual([row('aa34e9e23451d1f6b')])
  })

  it('parks a teammate as a persistent idle row across its stop/idle/lead-Stop cycle', () => {
    // Why: the interactive agent-teams shape observed live on 2.1.217 —
    // lifecycle events use `a<name>-<hex>` agent ids while background_tasks
    // uses unrelated `type: "teammate"` task ids. SubagentStop + TeammateIdle
    // fire at every TURN end while the teammate stays alive awaiting mail,
    // so the row must park idle and survive lead Stops, not vanish.
    const id = 'aprobe1-6d3cb5b52120b7bf'
    prompt('spawn probe')
    start(id, 'probe1')
    const task = { ...teammateTask, description: 'Run the shell command: sleep 25.' }
    const spawnStop = stop({ background_tasks: [task] })
    expect(spawnStop?.state).toBe('working')
    expect(spawnStop?.subagents).toEqual([row(id, 'working')])

    // Turn boundary: the row parks idle instead of leaving the sidebar.
    const stopped = claude({
      hook_event_name: 'SubagentStop',
      agent_id: id,
      agent_type: 'probe1',
      background_tasks: [task]
    })
    expect(stopped?.subagents).toEqual([row(id, 'idle')])

    claude({
      hook_event_name: 'TeammateIdle',
      teammate_name: 'probe1',
      team_name: 'session-56c87269'
    })

    // The confirmed idle row survives the lead Stop (its teammate task is
    // still listed) without pinning the pane working.
    const wakeStop = stop({ background_tasks: [task] })
    expect(wakeStop?.state).toBe('done')
    expect(wakeStop?.subagents).toEqual([row(id, 'idle')])
  })

  it('parks a working teammate via TeammateIdle when its id prefix matches the name', () => {
    const id = 'areviewer-6d3cb5b52120b7bf'
    prompt('spawn reviewer')
    start(id, 'security-reviewer')
    // Lead turn ends while the teammate works; pane stays working.
    expect(
      stop({ background_tasks: [{ id: 'trev', type: 'teammate', status: 'running' }] })?.state
    ).toBe('working')

    // Why: teammate name and agent type are separate Agent-tool inputs; the
    // lifecycle id embeds the former while the hook reports the latter.
    // TeammateIdle keyed by name parks it via the id prefix (fallback when
    // its SubagentStop was lost), so the pane settles back to the lead's
    // done state while the row stays visible as idle.
    const idled = teammateIdle('reviewer')
    expect(idled?.subagents).toEqual([row(id, 'idle')])
    expect(idled?.state).toBe('done')
  })

  it('scopes subagent rosters per pane', () => {
    start('a1', 'general-purpose')
    const otherPane = makePaneKey('tab-2', '22222222-2222-4222-8222-222222222222')
    const other = hookPane('claude', pane.state, otherPane)
    other.post({ hook_event_name: 'UserPromptSubmit', prompt: 'other' })
    const otherStop = other.post({ hook_event_name: 'Stop', background_tasks: [] })
    expect(otherStop?.payload.state).toBe('done')
    expect(otherStop?.payload.subagents).toBeUndefined()
  })

  it('clears roster state when the pane cache is cleared', () => {
    start('a1', 'general-purpose')
    clearPaneCacheState(pane.state, PANE_KEY)
    const done = stop()
    expect(done?.state).toBe('done')
    expect(done?.subagents).toBeUndefined()
  })

  it('does not clear a live AskUserQuestion card on subagent lifecycle events', () => {
    const question = askQuestion('Pick')
    expect(question?.state).toBe('waiting')

    const spawned = start('a1', 'general-purpose')
    expect(spawned?.state).toBe('waiting')
    expect(spawned?.interactivePrompt).toBe(question?.interactivePrompt)

    // Why: child-origin tool events must not overwrite the lead's cached
    // question card or read as the lead's own working state either.
    const childTool = toolEvent(
      'PreToolUse',
      'Bash',
      { command: 'sleep 5' },
      { agent_id: 'a1', agent_type: 'general-purpose' }
    )
    expect(childTool).toMatchObject({ state: 'waiting', toolName: 'AskUserQuestion' })
    expect(childTool?.interactivePrompt).toBe(question?.interactivePrompt)
  })

  it('keeps a child AskUserQuestion visible through its parallel sibling completion', () => {
    const question = askQuestion('Pick', { agent_id: 'a1', tool_use_id: 'question-1' })

    const siblingCompletion = send({
      hook_event_name: 'PostToolUse',
      agent_id: 'a1',
      tool_use_id: 'sibling-1',
      tool_name: 'Bash',
      tool_input: { command: 'sleep 5' }
    })

    expect(question?.state).toBe('waiting')
    // Restating the wait would replace the prompt row a receiver holds against other agents.
    expect(siblingCompletion).toBeNull()
  })

  it('preserves the interrupted flag across a gated working window', () => {
    prompt('long job')
    start('a1', 'general-purpose')
    const interrupted = stop({ is_interrupt: true })
    // Why: the child is still running, so the pane stays working and the
    // parse layer clamps `interrupted` off this intermediate emit.
    expect(interrupted?.state).toBe('working')
    expect(interrupted?.interrupted).toBeUndefined()

    // Why: the user's cancellation must survive to the terminal done so the
    // row reads "Interrupted by user" instead of a normal completion.
    expect(subagentStop('a1')).toMatchObject({ state: 'done', interrupted: true })
  })

  const bashEvent = (hookEventName: string, agentId: string, command: string) =>
    toolEvent(hookEventName, 'Bash', { command }, { agent_id: agentId })

  it('releases a child-owned wait when the blocked child stops without another tool event', () => {
    prompt('guarded task')
    expect(bashEvent('PermissionRequest', 'a-blocked', 'rm -rf build')?.state).toBe('waiting')

    // Why: the blocked child dying (killed, errored) must not pin the
    // permission wait on the pane forever.
    expect(subagentStop('a-blocked')?.state).toBe('working')
  })

  const gatedByChild = () => {
    prompt('bg task')
    start('a1', 'general-purpose')
    stop({ background_tasks: [running('a1')] })
  }

  it('restores a finished lead to done after a child permission wait clears', () => {
    gatedByChild()
    expect(bashEvent('PermissionRequest', 'a1', 'rm -rf build')?.state).toBe('waiting')
    expect(bashEvent('PreToolUse', 'a1', 'rm -rf build')?.state).toBe('working')

    // Why: the lead already stopped before the wait; draining the child
    // must resolve to done, not pin the pane on an invented 'working'.
    expect(subagentStop('a1')?.state).toBe('done')
  })

  it('resolves to done when a blocked child dies after the lead finished', () => {
    gatedByChild()
    bashEvent('PermissionRequest', 'a1', 'sleep 999')

    expect(subagentStop('a1')?.state).toBe('done')
  })

  it('removes a snapshot-seeded child missing from a present background_tasks list', () => {
    seed({ id: 'a77', startedAt: 1000, agentType: 'general-purpose' })
    prompt('after restart')
    // Why: teams sessions never send an EMPTY list — the alive teammate
    // entry must not keep a phantom pre-restart child gating the pane.
    const done = stop({ background_tasks: [{ ...teammateTask, description: 'alive' }] })
    expect(done?.state).toBe('done')
    expect(done?.subagents).toBeUndefined()
  })

  it('keeps a snapshot-seeded child working while background_tasks still lists it', () => {
    seed({ id: 'a77', startedAt: 1000, agentType: 'general-purpose' })
    prompt('after restart')
    const gated = stop({ background_tasks: [running('a77')] })
    expect(gated?.state).toBe('working')
    expect(gated?.subagents).toEqual([row('a77', 'working')])
  })

  it('keeps a live child omitted by an inventory with an unreadable entry', () => {
    start('alive-after-cap', 'general-purpose')
    const gated = stop({
      background_tasks: [running('a0'), { id: 'unreadable', status: 'running' }]
    })

    // Why: an unreadable entry may be this id, so omission cannot prove
    // the lifecycle-tracked child finished or was killed.
    expect(gated?.subagents).toContainEqual(row('alive-after-cap', 'working'))
    expect(gated?.state).toBe('working')
  })

  it('does not adopt a known child turn-boundary event as the lead state', () => {
    prompt('go')
    start('a1', 'general-purpose')
    // Why: a CLI that stops converting child Stops to SubagentStop must not
    // retire the pane while the lead still works.
    expect(stop({ agent_id: 'a1' })).toMatchObject({ state: 'working', prompt: 'go' })

    expect(stop({ background_tasks: [] })?.state).toBe('done')
  })

  it('scopes TeammateIdle to the exact teammate name for hyphen-prefix names', () => {
    // Anchor the emit to a completed lead; no-lead idle events deliberately make no status claim.
    prompt('spawn lanes')
    stop({ background_tasks: [] })
    const id = 'alane-hooks-6d3cb5b5'
    start(id, 'lane-hooks')
    // Why: teammate "lane" must not idle "lane-hooks"'s rows via the
    // `a<name>-` prefix — the id suffix after the name is hyphen-free hex.
    expect(teammateIdle('lane')?.subagents).toEqual([row(id, 'working')])

    // Why: the exact-name match parks the row idle (turn over, still alive).
    expect(teammateIdle('lane-hooks')?.subagents).toEqual([row(id, 'idle')])
  })

  it('keeps an inferred interrupt terminal across later child lifecycle events', () => {
    prompt('cancel me')
    start('aprobe-1', 'probe')
    subagentStop('aprobe-1')
    markClaudeLeadTurnInterrupted(pane.state, PANE_KEY)

    expect(teammateIdle('probe')).toMatchObject({ state: 'done', interrupted: true })
  })

  it('does not resurrect persisted idle child rows after a restart', () => {
    // Why: the roster tracks only working children now. A persisted idle
    // snapshot (from a build that kept idle rows) is a finished child, so
    // hydration must drop it — otherwise restart would re-pile the exact
    // squatting rows this fix removes.
    seed({
      id: 'aprobe2-6d3cb5b52120b7bf',
      state: 'idle',
      startedAt: 1000,
      agentType: 'security-reviewer'
    })
    prompt('after restart')
    const done = stop({ background_tasks: [{ ...teammateTask, description: 'alive teammate' }] })
    expect(done?.state).toBe('done')
    expect(done?.subagents).toBeUndefined()
  })

  it('rebuilds a running one-shot subagent from background_tasks after restart', () => {
    // Why: fresh listener state (post-restart) has no roster; a Stop that
    // reports a running non-teammate task must resurrect the child row and
    // keep the pane working rather than declaring done.
    prompt('resume')
    const gated = stop({
      background_tasks: [
        running('a77', { description: 'long build', agent_type: 'general-purpose' })
      ]
    })
    expect(gated?.state).toBe('working')
    expect(gated?.subagents).toEqual([
      expect.objectContaining({ id: 'a77', state: 'working', description: 'long build' })
    ])
  })
})

describe('clearClaudeAnsweredQuestionWait', () => {
  const clear = () => clearClaudeAnsweredQuestionWait(pane.state, PANE_KEY)
  const since = { stateStartedAt: expect.any(Number) }

  it('restores working for an answered lead question and drops the card', () => {
    prompt('pick a color')
    const wait = askQuestion('Red or Blue?')
    expect(wait?.state).toBe('waiting')
    expect(wait?.interactivePrompt).toBeDefined()

    expect(clear()).toEqual({ state: 'working', mainAgent: { state: 'working', ...since } })

    // Why: a child-driven refresh re-emits the cached lead state; the linger
    // bug would come back if it could resurrect the dismissed question.
    const childDriven = start('a1', 'probe')
    expect(childDriven?.state).toBe('working')
    expect(childDriven?.toolName).toBeUndefined()
    expect(childDriven?.interactivePrompt).toBeUndefined()
  })

  it('preserves tool-output provenance when restoring the lead preview after an answer', () => {
    prompt('inspect and ask')
    claude({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_response: { content: [{ type: 'text', text: 'raw command output' }] }
    })
    askQuestion('Continue?')

    clear()

    expect(pane.state.lastToolByPaneKey.get(PANE_KEY)).toMatchObject({
      lastAssistantMessage: 'raw command output',
      lastAssistantMessageIsToolOutput: true
    })
  })

  it('restores the stashed lead state for an answered child question', () => {
    prompt('go')
    start('a1', 'probe')
    stop()
    expect(askQuestion('Continue?', { agent_id: 'a1' })?.state).toBe('waiting')

    // Why: the lead already finished; the answer resumes the child, so the
    // emitted state is gated up to working only while that child still runs.
    const turnCompletedAt = expect.any(Number)
    expect(clear()).toEqual({
      state: 'working',
      turnCompletedAt,
      // The main agent's own fact rides beside the gated state: it finished, no verdict was given.
      mainAgent: { state: 'done', ...since }
    })
    expect(pane.state.claudeLeadStateByPaneKey.get(PANE_KEY)).toEqual({
      state: 'done',
      ...since,
      turnCompletedAt
    })

    expect(subagentStop('a1')?.state).toBe('done')
  })

  it('falls back to working when no lead record exists', () => {
    expect(clear()).toEqual({ state: 'working', mainAgent: { state: 'working', ...since } })
  })
})

// A fresh listener state is what Quirky has after a restart: the lead-turn cache is in-memory only,
// so a session that outlived the app reports its next child event with no cached lead.
describe('Claude child lifecycle events with no cached lead state', () => {
  const forgetLead = () => pane.state.claudeLeadStateByPaneKey.delete(PANE_KEY)

  it.each([
    ['SubagentStop', { hook_event_name: 'SubagentStop', agent_id: 'achild-0000000000000001' }],
    ['TeammateIdle', { hook_event_name: 'TeammateIdle', teammate_name: 'reviewer' }]
  ])('makes no status claim from an unknown start-less %s', (_name, payload) => {
    expect(send(payload)).toBeNull()
    expect(rosterSize()).toBe(0)
  })

  it('still reports working for a start-less SubagentStart, which proves activity', () => {
    expect(start('achild-0000000000000002', 'reviewer')?.state).toBe('working')
  })

  it('still gates a start-less SubagentStop up to working while another child runs', () => {
    start('achild-0000000000000003', 'reviewer')
    start('achild-0000000000000004', 'reviewer')
    forgetLead()

    expect(subagentStop('achild-0000000000000003')?.state).toBe('working')
  })

  it('keeps the parent working when a current-runtime child drains with no cached lead', () => {
    start('a0000000000000006', 'reviewer')
    forgetLead()

    expect(subagentStop('a0000000000000006')?.state).toBe('working')
    expect(rosterSize()).toBe(0)
  })

  it('keeps the parent working when an exact-name teammate idles with no cached lead', () => {
    start('areviewer-6d3cb5b5', 'reviewer')
    forgetLead()

    const idled = teammateIdle('reviewer')

    expect(idled?.state).toBe('working')
    expect(idled?.subagents).toEqual([row('areviewer-6d3cb5b5', 'idle')])
  })

  it('keeps a restored teammate after its exact idle proves the live identity', () => {
    seed({ id: 'areviewer-8f5dc7d7', agentType: 'reviewer' })

    expect(send({ hook_event_name: 'TeammateIdle', teammate_name: 'reviewer' })).toMatchObject({
      restoredUnconfirmed: true,
      payload: { state: 'working', subagents: [row('areviewer-8f5dc7d7', 'idle')] }
    })

    const leadStop = stop({
      background_tasks: [{ id: 'treviewer', type: 'teammate', status: 'running' }]
    })

    expect(leadStop?.subagents).toEqual([row('areviewer-8f5dc7d7', 'idle')])
  })

  it('keeps the parent working when a known teammate-shaped child stops', () => {
    start('areviewer-7e4cb6c6', 'reviewer')
    forgetLead()

    const stopped = subagentStop('areviewer-7e4cb6c6')

    expect(stopped?.state).toBe('working')
    expect(stopped?.subagents).toEqual([row('areviewer-7e4cb6c6', 'idle')])
  })

  it('leaves an unrelated restored child explicitly unconfirmed after runtime work drains', () => {
    seed({ id: 'a0000000000000008', agentType: 'reviewer' })
    expect(start('a0000000000000009', 'reviewer')?.state).toBe('working')
    const end = (agent_id: string) => send({ hook_event_name: 'SubagentStop', agent_id })

    expect(end('a0000000000000009')).toMatchObject({
      restoredUnconfirmed: true,
      payload: { state: 'working', subagents: [row('a0000000000000008', 'working')] }
    })
    expect(pane.state.claudeSubagentRosterByPaneKey.get(PANE_KEY)).toEqual(
      new Map([
        [
          'a0000000000000008',
          expect.objectContaining({ state: 'working', restoredFromSnapshot: true })
        ]
      ])
    )

    expect(end('a0000000000000008')).toMatchObject({
      restoredUnconfirmed: true,
      payload: { state: 'working', subagents: undefined }
    })
    expect(rosterSize()).toBe(0)
  })

  it('keeps a restored sibling gated when a current lead is still working', () => {
    seed({ id: 'a0000000000000010' })
    prompt('continue')
    start('a0000000000000011')

    const stopped = subagentStop('a0000000000000011')

    expect(stopped?.state).toBe('working')
    expect(stopped?.subagents).toEqual([row('a0000000000000010', 'working')])
  })

  it('keeps a legacy lead Stop unconfirmed when only a restored child gates it', () => {
    seed({ id: 'a0000000000000012' })

    expect(send({ hook_event_name: 'Stop' })).toMatchObject({
      restoredUnconfirmed: true,
      payload: { state: 'working', subagents: [row('a0000000000000012')] }
    })
  })

  it('does not let a truncated terminal inventory confirm a restored child', () => {
    seed({ id: 'arestored' })

    const stopped = send({
      hook_event_name: 'Stop',
      background_tasks: [
        { id: 'finished-0', type: 'subagent', status: 'completed' },
        { id: 'unreadable', status: 'completed' }
      ]
    })

    expect(stopped).toMatchObject({
      restoredUnconfirmed: true,
      payload: { state: 'working', subagents: [row('arestored')] }
    })
  })

  it('resolves a first-event child wait back to working when that child stops', () => {
    expect(
      claude({
        hook_event_name: 'PermissionRequest',
        agent_id: 'a0000000000000007',
        tool_name: 'Bash'
      })?.state
    ).toBe('waiting')

    expect(subagentStop('a0000000000000007')?.state).toBe('working')
  })

  it('keeps a live lead working when its child stops', () => {
    prompt('spawn reviewer')
    start('achild-0000000000000005', 'reviewer')

    expect(subagentStop('achild-0000000000000005')?.state).toBe('working')
  })
})

// Claude's internal agents (recap, prompt suggestions, /btw) fire only SubagentStop, with
// `agent_type: ''`. Measured on 2.1.332: the recap fired three minutes after an interrupted turn.
describe('Claude internal-agent SubagentStop with a cached lead', () => {
  // Stores each published row as the hook server does, since the claim is judged against it.
  const post = (payload: Record<string, unknown>) =>
    pane.accept({ session_id: 'session-internal-agent', ...payload })

  it('does not republish an interrupted turn when the recap stops', () => {
    post({ hook_event_name: 'UserPromptSubmit', prompt: 'run the tests' })
    post({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'pnpm test' }
    })
    const recap = post({
      hook_event_name: 'SubagentStop',
      agent_id: 'aab3c41a3e1be0b83',
      agent_type: '',
      background_tasks: [],
      session_crons: []
    })

    expect(recap).toBeNull()
  })

  it('still republishes when a launched background agent stops after its start was missed', () => {
    post({ hook_event_name: 'UserPromptSubmit', prompt: 'review in background' })
    post({
      hook_event_name: 'PostToolUse',
      tool_name: 'Agent',
      tool_response: { isAsync: true, status: 'async_launched', agentId: 'a1' }
    })

    const stopped = post({ hook_event_name: 'SubagentStop', agent_id: 'a1' })

    expect(stopped?.payload.state).toBe('working')
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import { appendFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  markCodexLeadTurnInterrupted,
  reconcileRemoteCodexState,
  seedCodexStateFromSnapshot
} from './agent-hook-listener/providers/codex-state'
import { hookPane, PANE_KEY, trackTempDirs, writeJsonl } from './agent-hook-listener-test-harness'

let pane: ReturnType<typeof hookPane>

beforeEach(() => {
  pane = hookPane('codex')
})

const post = (payload: Record<string, unknown>) => pane.post(payload)
const row = (payload: Record<string, unknown>) => pane.post(payload)?.payload
const hook = (hook_event_name: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name,
  ...extra
})
const bash = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  hook(hook_event_name, { tool_name: 'Bash', ...extra })

/**
 * Codex runs its `PermissionRequest` hook as decider #1, ahead of its own review agent and ahead
 * of the user, so the event alone never means a human is blocked. These pin which approvals stay
 * "Needs You" and which read as ongoing work (STA-7698).
 */
describe('Codex approval ownership', () => {
  const newRoot = trackTempDirs('codex-approval-ownership-')

  /** Writes a rollout carrying one `turn_context`, optionally naming a reviewer. */
  function writeRollout(options: { reviewer?: string; fileName?: string }): string {
    const path = join(newRoot(), '2026', '09', '17', options.fileName ?? 'rollout-session.jsonl')
    return writeJsonl(path, [
      {
        type: 'turn_context',
        payload: {
          cwd: '/repo',
          model: 'gpt-5-codex',
          approval_policy: 'on-request',
          ...(options.reviewer === undefined ? {} : { approvals_reviewer: options.reviewer })
        }
      }
    ])
  }

  const child = { agent_id: 'child-after-relay-restart', agent_type: 'worker' }
  const approvalState = (transcript_path: string, extra: Record<string, unknown> = {}) =>
    row(bash('PermissionRequest', { transcript_path, ...extra }))?.state
  const childApprovalState = (transcriptPath: string) => approvalState(transcriptPath, child)
  const childToolEndState = () => row(bash('PostToolUse', child))?.state

  it.each([
    ['reads an auto-reviewed approval as ongoing work, not as needing the user', 'auto_review'],
    [
      'accepts Codex’s legacy guardian_subagent reviewer spelling as auto review',
      'guardian_subagent'
    ]
  ])('%s', (_title, reviewer) => {
    expect(approvalState(writeRollout({ reviewer }))).toBe('working')
  })

  it.each([
    ['keeps a user-reviewed approval waiting', { reviewer: 'user' }],
    ['keeps waiting when the rollout names no reviewer, as older Codex builds do not', {}]
  ])('%s', (_title, rollout) => {
    expect(approvalState(writeRollout(rollout))).toBe('waiting')
  })

  it.each([
    [
      'reconciles reviewer ownership before a child-first auto-reviewed approval',
      'auto_review',
      'working'
    ],
    ['keeps a child-first manual approval waiting after reviewer reconciliation', 'user', 'waiting']
  ])('%s', (_title, reviewer, expected) => {
    expect(childApprovalState(writeRollout({ reviewer }))).toBe(expected)
  })

  it('keeps the parent reviewer after a child with a different reviewer is observed', () => {
    const parentPath = writeRollout({ reviewer: 'auto_review', fileName: 'rollout-parent.jsonl' })
    const childPath = writeRollout({ reviewer: 'user', fileName: 'rollout-child.jsonl' })

    expect(approvalState(parentPath)).toBe('working')
    expect(childApprovalState(childPath)).toBe('waiting')
    expect(childToolEndState()).toBe('working')
    expect(approvalState(parentPath)).toBe('working')
  })

  it('does not clear a readable parent reviewer when a child rollout is unavailable', () => {
    const parentPath = writeRollout({ reviewer: 'auto_review', fileName: 'rollout-parent.jsonl' })
    const missingChild = join(newRoot(), 'missing-child.jsonl')

    expect(approvalState(parentPath)).toBe('working')
    expect(childApprovalState(missingChild)).toBe('waiting')
    expect(childToolEndState()).toBe('working')
    expect(approvalState(parentPath)).toBe('working')
  })

  it('follows a thread settings update that switches the reviewer back to the user', () => {
    const transcriptPath = writeRollout({ reviewer: 'auto_review' })
    expect(approvalState(transcriptPath)).toBe('working')

    const settings = {
      type: 'thread_settings_applied',
      thread_settings: { approvals_reviewer: 'user' }
    }
    appendFileSync(transcriptPath, `${JSON.stringify({ type: 'event_msg', payload: settings })}\n`)

    expect(approvalState(transcriptPath)).toBe('waiting')
  })

  it('keeps waiting when the rollout cannot be read at all', () => {
    expect(approvalState(join(newRoot(), 'absent.jsonl'))).toBe('waiting')
  })

  it('does not retain auto review when a later rollout read is unreadable', () => {
    const transcriptPath = writeRollout({ reviewer: 'auto_review' })
    expect(approvalState(transcriptPath)).toBe('working')

    rmSync(transcriptPath)

    expect(approvalState(transcriptPath)).toBe('waiting')
  })

  it('keeps waiting when no transcript path is supplied', () => {
    expect(row(bash('PermissionRequest'))?.state).toBe('waiting')
  })

  it('still waits on request_user_input under auto review, which no reviewer can answer', () => {
    const transcript_path = writeRollout({ reviewer: 'auto_review' })
    approvalState(transcript_path)

    const question = row(hook('PreToolUse', { tool_name: 'request_user_input', transcript_path }))

    expect(question?.state).toBe('waiting')
  })

  it('does not carry one session’s reviewer into the next rollout', () => {
    const autoReviewed = writeRollout({ reviewer: 'auto_review', fileName: 'rollout-first.jsonl' })
    expect(approvalState(autoReviewed)).toBe('working')

    const unstated = writeRollout({ fileName: 'rollout-second.jsonl' })

    expect(approvalState(unstated)).toBe('waiting')
  })

  it('leaves the surrounding turn working, so an auto-reviewed turn never flaps', () => {
    const transcript_path = writeRollout({ reviewer: 'auto_review' })
    const states = [
      hook('UserPromptSubmit', { prompt: 'ship it' }),
      bash('PreToolUse'),
      bash('PermissionRequest'),
      bash('PostToolUse')
    ].map((payload) => row({ ...payload, transcript_path })?.state)

    expect(states).toEqual(['working', 'working', 'working', 'working'])
  })
})

describe('Codex async questions', () => {
  // Shapes captured from a live Codex 0.166 run.
  const QUESTIONS = {
    questions: [
      { title: 'Which database should the probe use?', options: ['Postgres', 'SQLite', 'MySQL'] },
      { title: 'What should the probe name the new table?' }
    ]
  }
  const turn = { turn_id: 'turn-1' }
  const ASK = hook('PreToolUse', {
    ...turn,
    tool_name: 'request_user_input_async',
    tool_input: QUESTIONS,
    tool_use_id: 'call_3_1'
  })
  const ACCEPTED = { ...ASK, hook_event_name: 'PostToolUse', tool_response: '{"accepted":true}' }
  const submit = (prompt: string, turn_id = 'turn-1') =>
    hook('UserPromptSubmit', { turn_id, prompt })
  const reply = (index: number) =>
    submit(
      `<send_user_message_question_reply>\n${JSON.stringify([
        {
          answer: 'SQLite',
          question: QUESTIONS.questions[index]!.title,
          questionItemId: JSON.stringify(['request_user_input_async', 'call_3_1', index])
        }
      ])}\n</send_user_message_question_reply>`
    )
  const report = (payload: Record<string, unknown>) => {
    const event = post(payload)
    if (!event) {
      throw new Error('Expected a Codex hook event')
    }
    return event.payload
  }
  const waitingOnQuestion = {
    state: 'waiting',
    toolName: 'request_user_input_async',
    interactivePrompt: JSON.stringify(QUESTIONS)
  }

  it('waits on an open question through the turn until every question is answered', () => {
    report(submit('Set up a db'))

    expect(report(ASK)).toMatchObject(waitingOnQuestion)
    expect(report(ACCEPTED)).toMatchObject(waitingOnQuestion)
    report(bash('PreToolUse', turn))
    const approval = report(
      bash('PermissionRequest', { ...turn, tool_input: { command: 'pnpm tc' } })
    )
    expect(approval.state).toBe('waiting')
    expect(approval.interactivePrompt).toContain('"approval"')
    report(bash('PostToolUse', turn))
    expect(report(reply(0))).toMatchObject({ ...waitingOnQuestion, prompt: 'Set up a db' })

    const answered = report(reply(1))
    expect(answered).toMatchObject({ state: 'working', prompt: 'Set up a db' })
    expect(answered.interactivePrompt).toBeUndefined()
    expect(report(bash('PostToolUse', turn)).prompt).toBe('Set up a db')
    expect(report(hook('Stop', turn))).toMatchObject({ state: 'done', prompt: 'Set up a db' })
  })

  it('drops open questions when the user sends a plain message instead of a reply', () => {
    report(submit('Set up a db'))
    report(ASK)
    expect(report(ACCEPTED)).toMatchObject(waitingOnQuestion)

    const steered = report(submit('> Which database should the probe use?\n\nSQLite'))
    expect(steered).toMatchObject({
      state: 'working',
      prompt: '> Which database should the probe use? SQLite'
    })
    expect(steered.interactivePrompt).toBeUndefined()
  })

  it('drops an unanswered question when the turn ends', () => {
    report(submit('Set up a db'))
    report(ASK)
    expect(report(ACCEPTED)).toMatchObject(waitingOnQuestion)

    expect(report(hook('Stop', turn))).toMatchObject({ state: 'done' })
    const next = report(submit('Next', 'turn-2'))
    expect(next).toMatchObject({ state: 'working' })
    expect(next.interactivePrompt).toBeUndefined()
  })
})

describe("Codex's Interrupt hook", () => {
  // Payload shape from codex-rs/hooks/schema/generated/interrupt.command.input.schema.json.
  const INTERRUPT = hook('Interrupt', {
    session_id: 'session-1',
    turn_id: 'turn-1',
    transcript_path: null,
    cwd: '/repo',
    model: 'gpt-5.5',
    permission_mode: 'default'
  })
  const cancelled = { state: 'done', outcome: 'cancellation' }
  const startTurn = () => post(hook('UserPromptSubmit', { prompt: 'list files' }))

  it('ends a turn blocked on an approval the user declined with Esc', () => {
    startTurn()
    expect(row(bash('PermissionRequest'))?.state).toBe('waiting')

    expect(row(INTERRUPT)).toMatchObject({
      state: 'done',
      interrupted: true,
      prompt: 'list files',
      mainAgent: cancelled
    })
  })

  it('ends a turn the user cancelled mid-tool', () => {
    startTurn()
    expect(row(bash('PreToolUse'))?.state).toBe('working')

    expect(row(INTERRUPT)).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: cancelled
    })
  })

  it('keeps live child work in the row while the main agent reads cancelled', () => {
    const child = { agent_id: 'child', agent_type: 'worker' }
    startTurn()
    post(hook('SubagentStart', child))

    const interrupted = row(INTERRUPT)
    expect(interrupted?.state).toBe('working')
    expect(interrupted?.mainAgent).toMatchObject(cancelled)
    expect(interrupted?.subagents?.map((subagent) => subagent.id)).toEqual(['child'])

    // A late child event must not resurrect the cancelled main turn.
    expect(row(bash('PostToolUse', child))?.mainAgent).toMatchObject(cancelled)

    expect(row(hook('SubagentStop', { agent_id: 'child' }))).toMatchObject({
      state: 'done',
      interrupted: true
    })
  })

  it('clears the cancellation when the next turn starts', () => {
    startTurn()
    post(INTERRUPT)
    startTurn()
    const lead = pane.state.codexLeadStateByPaneKey.get(PANE_KEY)
    expect(lead).toMatchObject({ state: 'working' })
    expect(lead?.outcome).toBeUndefined()
  })
})

describe('the Codex root record', () => {
  const relayed = (
    eventName: string,
    status: Parameters<typeof reconcileRemoteCodexState>[4],
    agentId?: string
  ) => reconcileRemoteCodexState(pane.state, PANE_KEY, eventName, agentId, status, undefined)
  const relayedDone = { state: 'done', prompt: 'ship', agentType: 'codex' } as const
  const lead = () => pane.state.codexLeadStateByPaneKey.get(PANE_KEY)

  it('records the cancellation when a relay forwards the Interrupt row', () => {
    relayed('PermissionRequest', { state: 'waiting', prompt: 'ship', agentType: 'codex' })

    expect(relayed('Interrupt', { ...relayedDone, interrupted: true })).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
  })

  it("takes the row's own mainAgent fact over the inferred aggregate", () => {
    const mainAgent = { state: 'done', outcome: 'cancellation', stateStartedAt: 42 } as const
    seedCodexStateFromSnapshot(pane.state, PANE_KEY, {
      state: 'waiting',
      model: 'gpt-5.4',
      subagents: [{ id: 'child', state: 'working', startedAt: 1 }],
      mainAgent
    })
    expect(lead()).toEqual({ ...mainAgent, model: 'gpt-5.4' })
  })

  it('still infers the root state from an older row that carries no main agent', () => {
    seedCodexStateFromSnapshot(pane.state, PANE_KEY, {
      state: 'waiting',
      subagents: [{ id: 'child', state: 'waiting', startedAt: 1 }]
    })
    expect(lead()).toMatchObject({ state: 'working' })
  })

  it("republishes a relayed row with the mainAgent fact main holds, not the relay's", () => {
    expect(relayed('Stop', relayedDone).mainAgent).toEqual({
      state: 'done',
      stateStartedAt: expect.any(Number)
    })
  })

  it('carries the cancellation Quirky inferred into a late relayed Stop', () => {
    markCodexLeadTurnInterrupted(pane.state, PANE_KEY)
    expect(relayed('Stop', relayedDone).mainAgent).toMatchObject({
      state: 'done',
      outcome: 'cancellation'
    })
  })

  it('folds a relayed waiting child through the shared rule, keeping the root fact', () => {
    // The relay's aggregate says `working`; main re-derives the row from the roster instead.
    const reconciled = relayed(
      'PermissionRequest',
      {
        state: 'working',
        prompt: 'ship',
        agentType: 'codex',
        subagents: [{ id: 'child', state: 'waiting', startedAt: 1 }]
      },
      'child'
    )
    expect(reconciled).toMatchObject({ state: 'waiting', mainAgent: { state: 'working' } })
  })
})

describe('Codex tool previews and questions', () => {
  it.each(['codex', 'droid'] as const)(
    'clears stale %s tool input when a same-tool update has explicit unpreviewable input',
    (source) => {
      const tool = hookPane(source)
      const use = (hookEventName: string, tool_input: unknown) =>
        tool.post(hook(hookEventName, { tool_name: 'BespokeTool', tool_input }))
      use('PreToolUse', 'old preview')

      const next = use('PermissionRequest', { request_id: 'approval-1' })

      expect(next?.payload.toolName).toBe('BespokeTool')
      expect(next?.payload.toolInput).toBeUndefined()
    }
  )

  it('maps Codex request_user_input PreToolUse to waiting with the question card, then clears on the answer', () => {
    // Real Codex 0.145 shapes: PreToolUse fires while blocked on the answer (no Stop),
    // PostToolUse carries the answers, Stop ends the turn.
    const questions = {
      questions: [
        {
          id: 'color_preference',
          header: 'Color',
          question: 'Which color do you prefer: red or blue?',
          options: [{ label: 'Blue', description: 'Choose blue.' }]
        }
      ]
    }
    const call = { tool_name: 'request_user_input', tool_input: questions, tool_use_id: 'call_1' }
    expect(row(hook('PreToolUse', call))).toMatchObject({
      state: 'waiting',
      toolName: 'request_user_input',
      interactivePrompt: JSON.stringify(questions)
    })

    const answered = row(
      hook('PostToolUse', {
        ...call,
        tool_response: '{"answers":{"color_preference":{"answers":["Blue"]}}}'
      })
    )
    expect(answered?.state).toBe('working')
    expect(answered?.interactivePrompt).toBeUndefined()

    expect(row(hook('Stop'))?.state).toBe('done')
  })

  it('keeps ordinary Codex PreToolUse mapped to working', () => {
    const working = row(hook('PreToolUse', { tool_name: 'shell', tool_input: { command: 'ls' } }))
    expect(working?.state).toBe('working')
    expect(working?.interactivePrompt).toBeUndefined()
  })
})

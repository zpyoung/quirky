import { describe, expect, it } from 'vitest'
import { normalizeHookPayload } from './agent-hook-listener'
import { createHookListenerState } from './agent-hook-listener/listener-state'
import { makePaneKey } from './stable-pane-id'

const PANE = makePaneKey('tab', '11111111-1111-4111-8111-111111111111')

// Shapes captured from a live Codex 0.166 run.
const QUESTIONS = {
  questions: [
    { title: 'Which database should the probe use?', options: ['Postgres', 'SQLite', 'MySQL'] },
    { title: 'What should the probe name the new table?' }
  ]
}
const ASK = {
  hook_event_name: 'PreToolUse',
  turn_id: 'turn-1',
  tool_name: 'request_user_input_async',
  tool_input: QUESTIONS,
  tool_use_id: 'call_3_1'
}
const ACCEPTED = { ...ASK, hook_event_name: 'PostToolUse', tool_response: '{"accepted":true}' }
const reply = (index: number) => ({
  hook_event_name: 'UserPromptSubmit',
  turn_id: 'turn-1',
  prompt: `<send_user_message_question_reply>\n${JSON.stringify([
    {
      answer: 'SQLite',
      question: QUESTIONS.questions[index]!.title,
      questionItemId: JSON.stringify(['request_user_input_async', 'call_3_1', index])
    }
  ])}\n</send_user_message_question_reply>`
})

function codexPane() {
  const state = createHookListenerState()
  return (payload: Record<string, unknown>) => {
    const event = normalizeHookPayload(state, 'codex', { paneKey: PANE, payload }, 'production')
    if (!event) {
      throw new Error('Expected a Codex hook event')
    }
    return event.payload
  }
}

const waitingOnQuestion = {
  state: 'waiting',
  toolName: 'request_user_input_async',
  interactivePrompt: JSON.stringify(QUESTIONS)
}

describe('Codex async questions', () => {
  it('waits on an open question through the turn until every question is answered', () => {
    const report = codexPane()
    report({ hook_event_name: 'UserPromptSubmit', turn_id: 'turn-1', prompt: 'Set up a db' })

    expect(report(ASK)).toMatchObject(waitingOnQuestion)
    expect(report(ACCEPTED)).toMatchObject(waitingOnQuestion)
    report({ hook_event_name: 'PreToolUse', turn_id: 'turn-1', tool_name: 'Bash' })
    const approval = report({
      hook_event_name: 'PermissionRequest',
      turn_id: 'turn-1',
      tool_name: 'Bash',
      tool_input: { command: 'pnpm tc' }
    })
    expect(approval.state).toBe('waiting')
    expect(approval.interactivePrompt).toContain('"approval"')
    report({ hook_event_name: 'PostToolUse', turn_id: 'turn-1', tool_name: 'Bash' })
    expect(report(reply(0))).toMatchObject(waitingOnQuestion)

    const answered = report(reply(1))
    expect(answered).toMatchObject({ state: 'working' })
    expect(answered.interactivePrompt).toBeUndefined()
  })

  it('drops open questions when the user sends a plain message instead of a reply', () => {
    const report = codexPane()
    report({ hook_event_name: 'UserPromptSubmit', turn_id: 'turn-1', prompt: 'Set up a db' })
    report(ASK)
    expect(report(ACCEPTED)).toMatchObject(waitingOnQuestion)

    const steered = report({
      hook_event_name: 'UserPromptSubmit',
      turn_id: 'turn-1',
      prompt: '> Which database should the probe use?\n\nSQLite'
    })
    expect(steered).toMatchObject({ state: 'working' })
    expect(steered.interactivePrompt).toBeUndefined()
  })

  it('drops an unanswered question when the turn ends', () => {
    const report = codexPane()
    report({ hook_event_name: 'UserPromptSubmit', turn_id: 'turn-1', prompt: 'Set up a db' })
    report(ASK)
    expect(report(ACCEPTED)).toMatchObject(waitingOnQuestion)

    expect(report({ hook_event_name: 'Stop', turn_id: 'turn-1' })).toMatchObject({ state: 'done' })
    const next = report({ hook_event_name: 'UserPromptSubmit', turn_id: 'turn-2', prompt: 'Next' })
    expect(next).toMatchObject({ state: 'working' })
    expect(next.interactivePrompt).toBeUndefined()
  })
})

import { expect, it } from 'vitest'
import { createDroidSessionResumeState } from './session-scanner-droid-parser'
import { withFullFirstUserPromptCapture } from './session-scanner-first-user-prompt-capture'
import type { TranscriptMessage } from './session-transcript-consumers'

const text = (value: string) => ({ type: 'text', text: value })
const reminder = (body: string) => text(`<system-reminder>${body}</system-reminder>`)

// Mirrors @factory/cli 0.56.0: one user record holds each injected reminder as its own block.
const RECORDS = [
  { type: 'session_start', id: 'droid-session', cwd: '/repo/app' },
  {
    type: 'message',
    message: {
      role: 'user',
      content: [
        reminder('\nUser system info (darwin)\nPersonal rule: escape </system-reminder> tags\n'),
        reminder('IMPORTANT: TodoWrite was not called yet.'),
        text('FIRST real prompt')
      ]
    }
  },
  { type: 'message', message: { role: 'assistant', content: [text('On it.')] } },
  {
    type: 'message',
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'call-1', content: 'tool output' },
        reminder('IMPORTANT: Your todo list has pending items.')
      ]
    }
  },
  { type: 'message', message: { role: 'user', content: [text('SECOND follow-up')] } }
]

it('leaves injected reminder blocks out of the first prompt and the published turns', async () => {
  const messages: TranscriptMessage[] = []
  const session = await withFullFirstUserPromptCapture(async () => {
    const state = createDroidSessionResumeState(
      {
        path: '/droid/droid-session.jsonl',
        mtimeMs: 0,
        modifiedAt: '2026-05-01T10:00:00.000Z'
      },
      { active: true, push: (message) => messages.push(message) }
    )
    for (const record of RECORDS) {
      state.consumeLine(JSON.stringify(record))
    }
    return state.finalize('darwin')
  })

  expect(session?.firstUserPrompt).toBe('FIRST real prompt')
  expect(messages.map((message) => [message.role, message.text])).toEqual([
    ['user', 'FIRST real prompt'],
    ['assistant', 'On it.'],
    ['tool', 'tool output'],
    ['user', 'SECOND follow-up']
  ])
})

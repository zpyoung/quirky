import { expect, it } from 'vitest'
import { withFullFirstUserPromptCapture } from './session-scanner-first-user-prompt-capture'
import {
  parseGeminiJsonlSessionLines,
  parseGeminiSessionContent
} from './session-scanner-gemini-parsers'
import type { TranscriptMessage } from './session-transcript-consumers'

const metadata = {
  sessionId: 'gemini-session',
  projectHash: 'project-hash',
  startTime: '2026-05-01T10:00:00.000Z',
  lastUpdated: '2026-05-01T10:00:00.000Z'
}
const setupTurn = {
  id: 'environment-context',
  timestamp: '2026-05-01T10:00:00.000Z',
  type: 'user',
  content: [
    {
      text: '<session_context>\nThis is the Gemini CLI. We are setting up the context for our chat.\nGEMINI.md: close </session_context> tags.\n</session_context>'
    }
  ]
}
const typedPrompt = 'Fix the login bug\n\nIt fails after a reload.'
const conversation = [
  {
    id: 'prompt',
    timestamp: '2026-05-01T10:01:00.000Z',
    type: 'user',
    content: [{ text: typedPrompt }]
  },
  {
    id: 'reply',
    timestamp: '2026-05-01T10:01:30.000Z',
    type: 'gemini',
    content: 'Looking into it.',
    model: 'gemini-3-pro'
  }
]

function sessionFile(name: string) {
  return { path: `/sessions/${name}`, mtimeMs: 1, modifiedAt: '2026-05-01T10:02:00.000Z' }
}

it('takes the title, first prompt, count and indexed text from what the user typed', async () => {
  const indexed: TranscriptMessage[] = []
  const session = await withFullFirstUserPromptCapture(() =>
    parseGeminiJsonlSessionLines({
      file: sessionFile('session.jsonl'),
      lines: [metadata, setupTurn, ...conversation].map((record) => JSON.stringify(record)),
      platform: 'darwin',
      messages: { active: true, push: (message) => indexed.push(message) }
    })
  )

  expect(session).toMatchObject({
    title: 'Fix the login bug It fails after a reload.',
    firstUserPrompt: typedPrompt,
    messageCount: 2
  })
  expect(session?.previewMessages.map((message) => message.text)).toEqual([
    'Fix the login bug It fails after a reload.',
    'Looking into it.'
  ])
  expect(indexed.map((message) => message.text)).toEqual([typedPrompt, 'Looking into it.'])
})

it('skips setup and hook turns in a whole-document session', async () => {
  const hookTurn = { type: 'user', content: '<hook_context>Branch: main</hook_context>' }
  const session = await parseGeminiSessionContent(
    sessionFile('session.json'),
    JSON.stringify({ ...metadata, messages: [setupTurn, hookTurn, ...conversation] }),
    'darwin'
  )

  expect(session).toMatchObject({
    title: 'Fix the login bug It fails after a reload.',
    messageCount: 2
  })
})

it.each([
  ['a text part', (text: string) => [{ text }]],
  ['a string', (text: string) => text]
])('keeps the prompt a headless run records after hook context in %s', async (_shape, content) => {
  const indexed: TranscriptMessage[] = []
  const hookContext = `<hook_context>${'Branch: main. '.repeat(20)}</hook_context>`
  const headlessTurn = { ...conversation[0], content: content(`${hookContext}\n\n${typedPrompt}`) }
  const session = await withFullFirstUserPromptCapture(() =>
    parseGeminiJsonlSessionLines({
      file: sessionFile('session.jsonl'),
      lines: [metadata, setupTurn, headlessTurn].map((record) => JSON.stringify(record)),
      platform: 'darwin',
      messages: { active: true, push: (message) => indexed.push(message) }
    })
  )

  expect(session).toMatchObject({
    title: 'Fix the login bug It fails after a reload.',
    firstUserPrompt: typedPrompt,
    messageCount: 1
  })
  expect(session?.previewMessages.map((message) => message.text)).toEqual([
    'Fix the login bug It fails after a reload.'
  ])
  expect(indexed.map((message) => message.text)).toEqual([typedPrompt])
})

it('reports no conversation for a chat closed before the first prompt', async () => {
  const session = await parseGeminiJsonlSessionLines({
    file: sessionFile('session.jsonl'),
    lines: [metadata, setupTurn].map((record) => JSON.stringify(record)),
    platform: 'darwin'
  })

  expect(session).toMatchObject({ messageCount: 0, previewMessages: [] })
})

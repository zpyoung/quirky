import { expect, it } from 'vitest'
import {
  createGeminiJsonlSessionResumeState,
  parseGeminiJsonlSessionLines
} from './session-scanner-gemini-parsers'
import type { TranscriptMessage } from './session-transcript-consumers'

const file = {
  path: '/sessions/session-2026-05-01T10-00-gemini.jsonl',
  mtimeMs: 1,
  modifiedAt: '2026-05-01T10:05:00.000Z'
}
const timestamp = '2026-05-01T10:00:00.000Z'
const metadata = {
  sessionId: 'gemini-session',
  projectHash: 'project-hash',
  startTime: timestamp,
  lastUpdated: timestamp
}
const updated = { $set: { lastUpdated: '2026-05-01T10:04:00.000Z' } }
const toolCall = { id: 'call-1', name: 'list_directory', args: { dir_path: '.' } }
const toolResponse = {
  id: 'tool-response',
  timestamp,
  type: 'user',
  content: [{ functionResponse: { id: 'call-1', name: 'list_directory', response: {} } }]
}

function user(id: string, text: string) {
  return { id, timestamp, type: 'user', content: [{ text }] }
}

function reply(id: string, content: string, total: number | null) {
  const tokens = total === null ? null : { input: 0, output: total, total }
  return { id, timestamp, type: 'gemini', content, tokens, model: 'gemini-3-pro' }
}

async function parse(records: object[]) {
  const indexed: string[] = []
  const session = await parseGeminiJsonlSessionLines({
    file,
    lines: records.map((record) => JSON.stringify(record)),
    platform: 'darwin',
    messages: { active: true, push: (message: TranscriptMessage) => indexed.push(message.text) }
  })
  return {
    title: session?.title,
    messageCount: session?.messageCount,
    totalTokens: session?.totalTokens,
    preview: session?.previewMessages.map((message) => message.text),
    indexed
  }
}

it('counts a tool-calling reply once, in its latest form', async () => {
  const lookup = reply('lookup', 'I will list the files.', 100)
  expect(
    await parse([
      metadata,
      user('prompt', 'Which files are here?'),
      updated,
      reply('lookup', 'I will list the files.', null),
      updated,
      { ...lookup, toolCalls: [{ ...toolCall, status: 'scheduled' }] },
      { ...lookup, toolCalls: [{ ...toolCall, status: 'success' }] },
      toolResponse,
      updated,
      reply('answer', 'There are two.', 50),
      updated
    ])
  ).toEqual({
    title: 'Which files are here?',
    messageCount: 3,
    totalTokens: 150,
    preview: ['Which files are here?', 'I will list the files.', 'There are two.'],
    indexed: ['Which files are here?', 'I will list the files.', 'There are two.']
  })
})

const twoTurns = [
  metadata,
  user('first', 'First question'),
  reply('first-reply', 'First answer', 10),
  toolResponse,
  user('second', 'Second question'),
  reply('second-reply', 'Second answer', 20)
]

it.each([
  ['a prompt', 'second', ['First question', 'First answer', 'Next question'], 10],
  [
    'an uncounted tool response',
    'tool-response',
    ['First question', 'First answer', 'Next question'],
    10
  ],
  ['an unknown message', 'missing', ['Next question'], 0]
])('drops the turns removed by a rewind to %s', async (_name, id, preview, totalTokens) => {
  expect(
    await parse([...twoTurns, { $rewindTo: id }, updated, user('next', 'Next question')])
  ).toMatchObject({ messageCount: preview.length, totalTokens, preview })
})

it('applies the removals and order that a history compression records', async () => {
  expect(
    await parse([
      ...twoTurns,
      user('summary', 'Summary so far'),
      {
        $patch: {
          removeIds: ['first', 'first-reply', 'tool-response'],
          orderIds: ['summary', 'second', 'second-reply']
        }
      }
    ])
  ).toMatchObject({
    messageCount: 3,
    totalTokens: 20,
    preview: ['Summary so far', 'Second question', 'Second answer']
  })
})

it('replaces the conversation from a full message list without indexing kept messages again', async () => {
  const result = await parse([
    ...twoTurns,
    { $set: { messages: [user('second', 'Second question'), user('new', 'New question')] } }
  ])
  expect(result).toMatchObject({
    messageCount: 2,
    totalTokens: 0,
    preview: ['Second question', 'New question']
  })
  expect(result.indexed.filter((text) => text === 'Second question')).toHaveLength(1)
  expect(result.indexed).toContain('New question')
})

it('keeps the cached session intact when an appended read is discarded', async () => {
  const cached = createGeminiJsonlSessionResumeState(file)
  for (const record of twoTurns) {
    cached.consumeLine(JSON.stringify(record))
  }
  const appended = cached.clone()
  appended.consumeLine(JSON.stringify(reply('second-reply', 'Second answer', 25)))
  appended.consumeLine(JSON.stringify({ $rewindTo: 'first-reply' }))

  expect(await appended.finalize('darwin')).toMatchObject({ messageCount: 1, totalTokens: 0 })
  expect(await cached.finalize('darwin')).toMatchObject({ messageCount: 4, totalTokens: 30 })
})

const setupText = '<session_context>\nThis is the Gemini CLI.\n</session_context>'
const hookText = '<hook_context>Branch: main</hook_context>'

it('rewinds to a context-only turn without counting it or dropping earlier turns', async () => {
  expect(
    await parse([
      metadata,
      user('setup', setupText),
      user('first', `${hookText}\n\nFirst question`),
      reply('first-reply', 'First answer', 10),
      user('hook', hookText),
      user('second', 'Second question'),
      reply('second-reply', 'Second answer', 20),
      { $rewindTo: 'hook' },
      user('next', 'Next question')
    ])
  ).toEqual({
    title: 'First question',
    messageCount: 3,
    totalTokens: 10,
    preview: ['First question', 'First answer', 'Next question'],
    indexed: ['First question', 'First answer', 'Second question', 'Second answer', 'Next question']
  })
})

it.each([
  ['a repeated id', user('setup', `${hookText}\n\nTyped prompt`)],
  ['a full message list', { $set: { messages: [user('setup', 'Typed prompt')] } }]
])('indexes a prompt that replaces a context-only turn through %s', async (_name, update) => {
  expect(await parse([metadata, user('setup', setupText), update, update])).toEqual({
    title: 'Typed prompt',
    messageCount: 1,
    totalTokens: 0,
    preview: ['Typed prompt'],
    indexed: ['Typed prompt']
  })
})

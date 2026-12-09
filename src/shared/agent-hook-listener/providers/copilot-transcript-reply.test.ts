import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readLastAssistantFromTranscriptOnce } from '../transcript-reader'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quirky-copilot-reply-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function read(records: Record<string, unknown>[]): string | undefined {
  const path = join(dir, 'events.jsonl')
  writeFileSync(path, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
  return readLastAssistantFromTranscriptOnce(path, 'copilot')
}

const reply = (content: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'assistant.message',
  data: { content },
  ...extra
})

describe('Copilot stop reply from events.jsonl', () => {
  it('takes this turn’s reply', () => {
    expect(
      read([{ type: 'user.message' }, reply('first'), { type: 'user.message' }, reply('second')])
    ).toBe('second')
  })

  it('finds nothing rather than the previous turn’s reply while this one is unflushed', () => {
    expect(
      read([{ type: 'user.message' }, reply('first'), { type: 'user.message' }])
    ).toBeUndefined()
  })

  it('skips subagent records', () => {
    expect(
      read([{ type: 'user.message' }, reply('lead'), reply('child', { agentId: 'sub-1' })])
    ).toBe('lead')
  })

  it('counts autopilot task_complete as the answer', () => {
    expect(
      read([
        { type: 'user.message' },
        { type: 'session.task_complete', data: { summary: 'done it' } }
      ])
    ).toBe('done it')
  })
})

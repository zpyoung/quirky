import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { waitForClaudeTranscriptInterrupt } from './claude-transcript-interrupt'

const ESCAPE_AT = Date.parse('2026-11-29T21:32:34.400Z')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function transcript(records: Record<string, unknown>[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-transcript-interrupt-'))
  dirs.push(dir)
  const path = join(dir, 'session.jsonl')
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(''))
  return path
}

// Shape copied from the bug-33 incident transcript (Claude Code 2.1.332).
function interruptRecord(timestamp: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'user',
    isSidechain: false,
    message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
    timestamp,
    ...extra
  }
}

describe('waitForClaudeTranscriptInterrupt', () => {
  it('confirms the cancel record Claude writes for the Escape', async () => {
    const path = transcript([interruptRecord('2026-11-29T21:32:34.520Z')])
    await expect(waitForClaudeTranscriptInterrupt(path, ESCAPE_AT, { waitMs: 0 })).resolves.toBe(
      true
    )
  })

  it.each([
    ['an earlier turn', interruptRecord('2026-11-29T21:20:00.000Z')],
    ['a sub-agent', interruptRecord('2026-11-29T21:32:34.520Z', { isSidechain: true })],
    [
      'the user quoting the marker',
      {
        ...interruptRecord('2026-11-29T21:32:34.520Z'),
        message: { role: 'user', content: 'why does it say [Request interrupted by user]?' }
      }
    ]
  ])('ignores a cancel record from %s', async (_label, record) => {
    const path = transcript([record])
    await expect(waitForClaudeTranscriptInterrupt(path, ESCAPE_AT, { waitMs: 0 })).resolves.toBe(
      false
    )
  })
})

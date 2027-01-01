import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PiDurableToolReceipts } from './durable-tool-receipts'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pi-durable-receipts-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('keeps the first receipt written after a crash tore the last one', () => {
  const receipts = new PiDurableToolReceipts(directory)
  receipts.recordApproval('task-1', 'digest', true, Date.now() + 60_000, 'scope')
  appendFileSync(join(directory, 'tool-effects.jsonl'), '{"row":"intent","ident')
  new PiDurableToolReceipts(directory).consumeApproval('task-1', 'digest')
  const reopened = new PiDurableToolReceipts(directory)
  expect(reopened.approval('task-1', 'digest')?.consumed).toBe(true)
})

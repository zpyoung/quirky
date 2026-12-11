import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { readMailboxWakeSnapshot } from './mailbox-wake-snapshot'

it('reads committed wake facts for just the requested Run from a read-only connection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-mailbox-wake-'))
  const filename = join(dir, 'orchestration.db')
  const writer = new OrchestrationDb(filename)
  const reader = new Database(filename, { readonly: true })
  try {
    const first = writer.createRun({
      objective: 'first',
      coordinatorHandle: 'term_first',
      coordinatorPaneKey: null
    })
    const second = writer.createRun({
      objective: 'second',
      coordinatorHandle: 'term_second',
      coordinatorPaneKey: null
    })
    const dispatch = createRootDispatch(
      writer,
      writer.createTask({ runId: first.id, spec: 'first' }).id,
      'term_worker'
    )
    createRootDispatch(
      writer,
      writer.createTask({ runId: second.id, spec: 'second' }).id,
      'term_other'
    )
    const snapshot = readMailboxWakeSnapshot(reader, first.id, Date.now())
    expect(snapshot?.rows.map(({ dispatchId }) => dispatchId)).toEqual([dispatch.id])
    expect(snapshot?.attentionFacts.get(dispatch.id)).toMatchObject({
      dispatchStatus: 'dispatched'
    })
  } finally {
    reader.close()
    writer.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

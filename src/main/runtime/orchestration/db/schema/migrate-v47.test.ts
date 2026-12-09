import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

it('leaves actual Run mail unread when upgrading away from heartbeats', () => {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-orchestration-v47-'))
  try {
    const path = join(directory, 'orchestration.db')
    const original = new OrchestrationDb(path)
    const { runId, heartbeatId, signalId } = (() => {
      try {
        const run = original.createRun({
          objective: 'Upgrade in flight',
          coordinatorHandle: 'coordinator',
          coordinatorPaneKey: null,
          workstreamId: 'ws_1'
        })
        const mail = { from: 'worker', to: `run:${run.id}`, runId: run.id }
        const heartbeat = original.insertMessage({ ...mail, type: 'heartbeat', subject: 'Alive' })
        const signal = original.insertMessage({
          ...mail,
          type: 'workstream_signal',
          subject: 'New work'
        })
        original.db.exec(
          'DROP INDEX idx_dispatch_follow_up_of; ALTER TABLE dispatch_contexts DROP COLUMN follow_up_of;'
        )
        original.db.pragma('user_version = 46')
        return { runId: run.id, heartbeatId: heartbeat.id, signalId: signal.id }
      } finally {
        original.close()
      }
    })()
    const upgraded = new OrchestrationDb(path)
    try {
      expect(upgraded.getMessageById(heartbeatId)?.read).toBe(1)
      expect(upgraded.getUnreadRunMailbox(runId).map((message) => message.id)).toEqual([signalId])
    } finally {
      upgraded.close()
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

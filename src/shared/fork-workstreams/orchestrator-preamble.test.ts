import { describe, expect, it } from 'vitest'
import { buildOrchestratorPreamble } from './orchestrator-preamble'

const COMMANDS = [
  'quirky workstream show',
  'quirky workstream todo',
  'quirky workstream log',
  'quirky workstream escalate',
  'quirky workstream milestone',
  'quirky workstream attach-file',
  'quirky orchestration worker-start',
  'quirky orchestration check'
]

describe('buildOrchestratorPreamble', () => {
  it.each(['fresh', 'restart', 'reopen'] as const)('names every command in %s mode', (mode) => {
    const text = buildOrchestratorPreamble({
      workstreamName: 'Checkout tax',
      folderPath: '/tmp/workstreams/checkout-tax',
      mode,
      workerCap: 6
    })
    for (const command of COMMANDS) {
      expect(text).toContain(command)
    }
    expect(text).toContain('never merge')
    expect(text).toContain('/tmp/workstreams/checkout-tax')
    expect(text).toContain('6')
  })

  it('tells a restarted or reopened orchestrator it replaces an earlier one', () => {
    for (const mode of ['restart', 'reopen'] as const) {
      const text = buildOrchestratorPreamble({
        workstreamName: 'x',
        folderPath: '/tmp/x',
        mode,
        workerCap: 4
      })
      expect(text).toContain('fresh orchestrator')
    }
    const fresh = buildOrchestratorPreamble({
      workstreamName: 'x',
      folderPath: '/tmp/x',
      mode: 'fresh',
      workerCap: 4
    })
    expect(fresh).not.toContain('fresh orchestrator')
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import { build, type Harness } from './workstream-supervisor.test-fixture'

describe('WorkstreamSupervisor quiet workers', () => {
  let harness: Harness

  beforeEach(() => {
    harness = build()
  })

  it('wakes once per stall even when the worker is not a workstream member', async () => {
    harness.state.quiet = [
      { dispatchId: 'disp9', handle: 'term_w', paneKey: null, quietMinutes: 15 }
    ]
    await harness.supervisor.pollQuietWorkers()
    harness.messages[0].read = true
    await harness.supervisor.pollQuietWorkers()

    expect(harness.messages).toHaveLength(1)
    expect(harness.messages[0]).toMatchObject({
      runId: 'run1',
      signal: { kind: 'worker-quiet', subject: 'disp9' }
    })
    expect(harness.messages[0].signal.summary).toContain('term_w')

    harness.state.quiet = []
    await harness.supervisor.pollQuietWorkers()
    harness.state.quiet = [
      { dispatchId: 'disp9', handle: 'term_w', paneKey: null, quietMinutes: 15 }
    ]
    await harness.supervisor.pollQuietWorkers()

    expect(harness.messages).toHaveLength(2)
  })

  it('says how long the transcript has shown no progress', async () => {
    harness.state.quiet = [
      { dispatchId: 'disp9', handle: 'term_w', paneKey: null, quietMinutes: 30 }
    ]
    await harness.supervisor.pollQuietWorkers()

    expect(harness.messages[0].signal.summary).toContain('30 minutes')
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import { build, type Harness } from './workstream-supervisor.test-fixture'

describe('WorkstreamSupervisor quiet workers', () => {
  let harness: Harness

  beforeEach(() => {
    harness = build()
  })

  // a worker blocked on a question the orchestrator never saw idled for 50 minutes on QRK-6
  it('wakes once per quiet spell for a worker with no heartbeat or worker_done, member or not', async () => {
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w' }]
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
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w' }]
    await harness.supervisor.pollQuietWorkers()

    expect(harness.messages).toHaveLength(2)
  })

  it('waits three heartbeat intervals, and stays silent when heartbeats are off', async () => {
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w' }]
    harness.state.heartbeatMinutes = 10
    await harness.supervisor.pollQuietWorkers()

    expect(harness.state.quietSince).toEqual(['2026-12-02T09:30:00.000Z'])
    expect(harness.messages[0].signal.summary).toContain('30 minutes')

    harness.state.quiet = []
    await harness.supervisor.pollQuietWorkers()
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w' }]
    // workers told not to send heartbeats always look quiet
    harness.state.heartbeatMinutes = null
    await harness.supervisor.pollQuietWorkers()

    expect(harness.messages).toHaveLength(1)
  })
})

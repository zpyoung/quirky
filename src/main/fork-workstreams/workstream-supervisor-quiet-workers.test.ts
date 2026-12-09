import { beforeEach, describe, expect, it } from 'vitest'
import { build, type Harness } from './workstream-supervisor.test-fixture'

describe('WorkstreamSupervisor quiet workers', () => {
  let harness: Harness

  beforeEach(() => {
    harness = build()
  })

  // a worker blocked on a question the orchestrator never saw idled for 50 minutes on QRK-6
  it('wakes once per quiet spell for a worker with no heartbeat or worker_done, member or not', async () => {
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w', quietMinutes: 15 }]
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
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w', quietMinutes: 15 }]
    await harness.supervisor.pollQuietWorkers()

    expect(harness.messages).toHaveLength(2)
  })

  it('asks for workers that missed three heartbeats and says how long each has been quiet', async () => {
    harness.state.quiet = [{ dispatchId: 'disp9', handle: 'term_w', quietMinutes: 30 }]
    await harness.supervisor.pollQuietWorkers()

    expect(harness.state.quietMissed).toEqual([3])
    expect(harness.messages[0].signal.summary).toContain('30 minutes')
  })
})

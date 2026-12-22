// The running child work a structured session publishes reaches the phone's strip.

import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { AgentChildWorkView } from '../../../src/shared/agent-status-child-work-view'
import type { AgentSessionSubscribeEvent } from '../../../src/shared/agent-session-wire'
import {
  backgroundTaskRowMeta,
  buildBackgroundTaskGroupsFromViews
} from '../../../src/shared/background-task-roster'
import { structuredSessionHost } from './mobile-structured-session.test-fixture'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import {
  batchEvent,
  CAPABLE,
  mutationOk,
  snapshotEvent
} from './use-mobile-structured-agent-session-queued.test-fixture'

function childView(id: string): AgentChildWorkView {
  return {
    id,
    providerId: `task-${id}`,
    kind: 'agent',
    description: `review ${id}`,
    state: 'working',
    membership: 'live',
    firstObservedAt: 1_000,
    observedAt: 2_000,
    stoppable: true,
    invocation: { invocationId: `spawn-${id}`, generation: 1 }
  }
}

function withChildren(hostNow?: number): AgentSessionSubscribeEvent {
  const snapshot = snapshotEvent()
  return snapshot.type === 'snapshot'
    ? {
        ...snapshot,
        ...(hostNow !== undefined ? { hostNow } : {}),
        backgroundTasks: {
          state: 'monitoring',
          supportsTaskStop: true,
          children: [childView('a'), childView('b')]
        }
      }
    : snapshot
}

describe('mobile structured session background tasks', () => {
  async function mount(event: AgentSessionSubscribeEvent) {
    const host = structuredSessionHost({ 'agentSession.cancel': mutationOk({}) })
    const hook = await host.mount({ agent: 'claude', hostSupport: CAPABLE }, event)
    return { host, hook }
  }

  it('returns the running children the host publishes, with live rows while the stream is', async () => {
    const { hook } = await mount(withChildren())
    const tasks = hook.current.backgroundTasks
    expect(tasks.view.show).toBe(true)
    expect(tasks.view.supportsStop).toBe(true)
    expect(tasks.view.children?.map((view) => view.id)).toEqual(['a', 'b'])
    expect(tasks.rowContext.transportObservation).toBe('live')
  })

  it('shows no strip for a host that reports nothing running', async () => {
    const { hook } = await mount(snapshotEvent())
    expect(hook.current.backgroundTasks.view.show).toBe(false)
  })

  it('keeps the roster but stops claiming live work once the connection drops', async () => {
    const { hook } = await mount(withChildren())
    await hook.update({ connected: false })
    expect(hook.current.backgroundTasks.view.children).toHaveLength(2)
    expect(hook.current.backgroundTasks.rowContext.transportObservation).toBe('unverifiable')
  })

  function stripElapsed(tasks: MobileStructuredBackgroundTasks): string {
    const [group] = buildBackgroundTaskGroupsFromViews(tasks.view.children ?? [], tasks.rowContext)
    // The strip reads host-stamped clocks on the host's clock: the phone's now less the offset.
    return backgroundTaskRowMeta(
      group!.tasks[0]!.row,
      Date.now() - tasks.rowContext.hostClockOffsetMs
    )
  }

  it('keeps the rows on a jitter-only frame and re-derives a shifted host clock', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const { host, hook } = await mount(withChildren(40_000))
    const first = hook.current.backgroundTasks
    expect(first.rowContext.hostClockOffsetMs).toBe(60_000)
    // Child first seen at host time 1_000; host now is 40_000.
    expect(stripElapsed(hook.current.backgroundTasks)).toBe('39s')

    // A later sample whose delivery took 300 ms longer: the same offset once rounded.
    const jitter = batchEvent()
    host.emit(jitter.type === 'batch' ? { ...jitter, hostNow: 39_700 } : jitter)
    expect(hook.current.backgroundTasks).toBe(first)

    // The host's clock jumped forward 20 s (a restart or correction): every elapsed moves with it.
    host.emit(withChildren(60_000))
    expect(hook.current.backgroundTasks.rowContext.hostClockOffsetMs).toBe(40_000)
    expect(stripElapsed(hook.current.backgroundTasks)).toBe('59s')
    clock.mockRestore()
  })

  it("stops one child through the host's background-task cancel", async () => {
    const { host, hook } = await mount(withChildren())
    await act(async () => {
      await hook.current.backgroundTasks.stop('task-a')
    })
    expect(host.request('agentSession.cancel').params).toMatchObject({
      turnId: 'background-tasks',
      scope: 'background-tasks',
      taskId: 'task-a'
    })
  })
})

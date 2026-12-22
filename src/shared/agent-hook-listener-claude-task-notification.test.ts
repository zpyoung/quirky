// Replays hook payloads recorded from Claude Code 2.1.287 over a real PTY
// (__fixtures__/claude-task-notification-hooks.jsonl, sidecar beside it). Claude owes the main
// agent one <task-notification> for every background task that ends, and delivers it after the
// task stops running — so "nothing running" is not "finished" (#23942).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookEventPayload } from './agent-hook-listener/listener-event'
import {
  clearPaneCacheState,
  createHookListenerState,
  movePaneCacheState
} from './agent-hook-listener/listener-state'
import { cacheRelayLegacyAgentStatus } from './agent-status-legacy-relay-cache'
import { markClaudeLeadTurnInterrupted } from './agent-hook-listener/providers/claude-roster-state'
import { ClaudeOwedNotificationExpiryTimers } from './claude-owed-notification-expiry-timers'
import { CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS } from './claude-owed-task-notifications'
import { makePaneKey } from './stable-pane-id'
import { hookPane, PANE_KEY, readCapturedHooks } from './agent-hook-listener-test-harness'

type CapturedRecord = {
  scenario: string
  t: number
  kind: 'hook' | 'key'
  payload?: Record<string, unknown>
}

const SESSION = '00000000-0000-4000-8000-000000000000'
const records = readCapturedHooks<CapturedRecord>('claude-task-notification-hooks.jsonl')
const scenarios = [...new Set(records.map((record) => record.scenario))]

function isTaskNotification(payload: Record<string, unknown>): boolean {
  return (
    payload.hook_event_name === 'UserPromptSubmit' &&
    typeof payload.prompt === 'string' &&
    payload.prompt.startsWith('<task-notification>')
  )
}

/** Pane state after each hook that published one, in capture order. */
function replay(scenario: string): { t: number; index: number; state: string }[] {
  const { post } = hookPane('claude')
  const published: { t: number; index: number; state: string }[] = []
  records.forEach((record, index) => {
    if (record.scenario !== scenario || !record.payload) {
      return
    }
    const event = post(record.payload)
    if (event && event.payload.sessionBoundary !== true) {
      published.push({ t: record.t, index, state: event.payload.state })
    }
  })
  return published
}

const shell = (id: string) => ({ id, type: 'shell', status: 'running' })
const runningAgent = (id: string) => ({ id, type: 'subagent', status: 'running' })
const prompt = (text: string) => ({ hook_event_name: 'UserPromptSubmit', prompt: text })
const notificationText = (id: string, rest = '<status>completed</status>') =>
  `<task-notification>\n<task-id>${id}</task-id>\n${rest}`
const notified = (id: string, rest?: string) => prompt(notificationText(id, rest))
const stop = (background_tasks?: unknown[]) => ({ hook_event_name: 'Stop', background_tasks })
const subagentStart = (agent_id: string) => ({
  hook_event_name: 'SubagentStart',
  agent_id,
  agent_type: 'general-purpose'
})
const subagentStop = (agent_id: string) => ({ hook_event_name: 'SubagentStop', agent_id })
const asyncLaunch = (agentId: string) => ({
  hook_event_name: 'PostToolUse',
  tool_name: 'Agent',
  tool_response: { isAsync: true, status: 'async_launched', agentId }
})
const bashLaunch = {
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_response: { backgroundTaskId: 'b1' }
}
const monitorLaunch = {
  hook_event_name: 'PostToolUse',
  tool_name: 'Monitor',
  tool_response: { taskId: 'b1' }
}

/** A listener whose every hook belongs to one session, already mid-turn. */
function listener(opening = 'run both') {
  const pane = hookPane('claude')
  const post = (payload: Record<string, unknown>) => pane.post({ session_id: SESSION, ...payload })
  post(prompt(opening))
  return { state: pane.state, post }
}

describe('Claude background task notifications', () => {
  const lastNotificationIndexOf = (scenario: string): number =>
    records.findLastIndex(
      (record) =>
        record.scenario === scenario && record.payload && isTaskNotification(record.payload)
    )
  // Why filtered: a scenario with no notification would pass this for any implementation.
  const notifyingScenarios = scenarios.filter((scenario) => lastNotificationIndexOf(scenario) >= 0)

  it.each(notifyingScenarios)(
    '%s: never reads done while a notification is still to come',
    (scenario) => {
      const lastNotificationIndex = lastNotificationIndexOf(scenario)
      const early = replay(scenario).filter(
        (row) => row.state === 'done' && row.index < lastNotificationIndex
      )
      expect(early.map((row) => row.t)).toEqual([])
    }
  )

  it.each(scenarios)('%s: settles to done once everything is delivered', (scenario) => {
    expect(replay(scenario).at(-1)?.state).toBe('done')
  })
})

describe('Claude owed task notifications outside the captures', () => {
  const launchAgent = (post: (payload: Record<string, unknown>) => unknown, agentId: string) => {
    post(subagentStart(agentId))
    post(asyncLaunch(agentId))
  }

  it('publishes an owed notification as live work the child list does not show', () => {
    const { post } = listener()
    launchAgent(post, 'a1')
    post(subagentStop('a1'))

    const stopped = post(stop([]))

    // A restart seeds a settled main agent only from a row that says no such work exists.
    expect(stopped).toMatchObject({
      claudeRunningNonAgentTask: true,
      payload: { state: 'working' }
    })
    expect(stopped?.payload.subagents).toBeUndefined()
  })

  it('does not announce a turn end the main agent is about to resume from', () => {
    const { post } = listener()
    launchAgent(post, 'a1')
    post(subagentStop('a1'))

    // A stamped working row is announced at once; this Stop is ~100 ms from the wake-up turn.
    const owedOnly = post(stop([]))
    expect(owedOnly?.payload.turnCompletedAt).toBeUndefined()

    launchAgent(post, 'a2')
    const childRunning = post(stop([runningAgent('a2')]))
    expect(childRunning?.payload.turnCompletedAt).toEqual(expect.any(Number))
  })

  it('drops what a replaced conversation was owed', () => {
    const { post } = listener()
    launchAgent(post, 'a1')
    post(subagentStop('a1'))

    post({ ...prompt('hello'), session_id: 'next-session' })
    const stopped = post({ ...stop([]), session_id: 'next-session' })

    expect(stopped?.payload.state).toBe('done')
  })

  it('owes again when a notified sub-agent resumes by itself and ends a second time', () => {
    const { post } = listener()
    launchAgent(post, 'a1')
    post(subagentStop('a1'))
    post(notified('a1'))
    post(stop([]))

    // Its own background work ending resumes it: a SubagentStart with no launching tool call.
    post(subagentStart('a1'))

    expect(post(subagentStop('a1'))?.payload.state).toBe('working')
  })

  it('keeps waiting on a Monitor whose event turns carry no status', () => {
    const { post } = listener()
    post(monitorLaunch)
    post(stop([shell('b1')]))
    post(notified('b1', '<event>tick 1</event>'))

    expect(post(stop([]))?.payload.state).toBe('working')
    post(notified('b1'))
    expect(post(stop([]))?.payload.state).toBe('done')
  })

  it('does not read a Stop that carries no inventory as a shell having ended', () => {
    const { post } = listener()
    post(bashLaunch)

    // A Claude build without `background_tasks` says nothing about the shell either way.
    expect(post({ hook_event_name: 'Stop' })?.payload.state).toBe('done')
  })

  /** 300 launches past the cap, on a pane whose hooks carry no session id. */
  const fanOut = () => {
    const { state, post } = hookPane('claude')
    post(prompt('fan out'))
    launchAgent(post, 'a1')
    const launchMore = (from: number, to: number) => {
      for (let index = from; index <= to; index += 1) {
        post(asyncLaunch(`a${index}`))
      }
    }
    return { state, post, launchMore }
  }

  it('past its cap forgets a launched task nobody is waiting on, never an owed one', () => {
    const { state, post, launchMore } = fanOut()
    post(subagentStop('a1'))
    launchMore(2, 301)

    expect(state.claudeLaunchedBackgroundTasksByPaneKey.get(PANE_KEY)?.size).toBe(256)
    expect(post(stop([]))?.payload.state).toBe('working')
  })

  it('at its cap makes room by forgetting a sub-agent already announced', () => {
    const { post, launchMore } = fanOut()
    post(subagentStop('a1'))
    post(notified('a1'))
    launchMore(2, 257)
    post(stop([runningAgent('a257')]))

    expect(post(subagentStop('a257'))?.payload.state).toBe('working')
  })

  it('owes a vanished shell on a failed turn end too', () => {
    const { post } = listener()
    post(bashLaunch)
    post(stop([shell('b1')]))
    post(prompt('and now?'))

    expect(post({ hook_event_name: 'StopFailure', background_tasks: [] })?.payload.state).toBe(
      'working'
    )
  })

  it('past its cap never forgets a task that is still running', () => {
    const { post, launchMore } = fanOut()
    post(stop([runningAgent('a1')]))
    launchMore(2, 301)
    post(stop([runningAgent('a1')]))

    expect(post(subagentStop('a1'))?.payload.state).toBe('working')
  })

  it('does not take a status tag printed by a Monitor for the task having ended', () => {
    const { post } = listener()
    post(monitorLaunch)
    post(stop([shell('b1')]))
    const event = '<summary>Monitor event: "health"</summary>\n<event><status>up</status></event>'
    post(notified('b1', event))

    expect(post(stop([]))?.payload.state).toBe('working')
  })

  it('does not wait on a teammate the roster parks idle, whose turn end is not a finish', () => {
    const { post } = listener()
    launchAgent(post, 'areviewer-6d3cb5b52120b7bf')
    post({ hook_event_name: 'TeammateIdle', teammate_name: 'reviewer' })
    post(subagentStop('areviewer-6d3cb5b52120b7bf'))

    expect(post(stop([]))?.payload.state).toBe('done')
  })
})

describe('Claude owed task notifications that never arrive', () => {
  const MOVED_PANE_KEY = makePaneKey('tab-2', '22222222-2222-4222-8222-222222222222')
  const LEASE = CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-02T12:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A listener whose host stores each row and restates it at expiry, as main and the relay do. */
  function host() {
    const state = createHookListenerState()
    const restated: AgentHookEventPayload[] = []
    const store = (row: AgentHookEventPayload) =>
      cacheRelayLegacyAgentStatus(state, row, 16, (paneKey) => clearPaneCacheState(state, paneKey))
    const timers = new ClaudeOwedNotificationExpiryTimers(state)
    const publish = (row: AgentHookEventPayload) => {
      restated.push(row)
      store(row)
    }
    const post = (
      payload: Record<string, unknown>,
      paneKey = PANE_KEY,
      envelope: Record<string, unknown> = {}
    ) => {
      const event = hookPane('claude', state, paneKey).post(
        { session_id: SESSION, ...payload },
        envelope
      )
      if (event) {
        store(event)
      }
      timers.arm(paneKey, publish)
      return event
    }
    post(prompt('start the dev server'))
    return { state, post, restated, timers, store, arm: () => timers.arm(PANE_KEY, publish) }
  }

  /** The main agent launched shell b1, ended its turn, and b1 then vanished unannounced. */
  function shellGoneUnannounced() {
    const h = host()
    h.post(bashLaunch)
    h.post(stop([shell('b1')]))
    h.post(prompt('thanks'))
    return { ...h, stopped: h.post(stop([])) }
  }

  it('restates the pane done once an idle main agent was owed for the whole lease', () => {
    const { stopped, restated } = shellGoneUnannounced()
    expect(stopped?.payload.state).toBe('working')

    vi.advanceTimersByTime(LEASE - 1)
    expect(restated).toEqual([])
    vi.advanceTimersByTime(1)

    expect(restated).toHaveLength(1)
    expect(restated[0]).toMatchObject({
      paneKey: PANE_KEY,
      claudeRunningNonAgentTask: false,
      payload: { state: 'done', agentType: 'claude' }
    })
    expect(restated[0].payload.workingMode).toBeUndefined()
  })

  it('waits out the remainder when its timer fires before the wall clock reaches the deadline', () => {
    const { restated } = shellGoneUnannounced()
    const deadline = Date.now() + LEASE
    // Node can run a timer a millisecond early by the wall clock.
    const wallClock = vi.spyOn(Date, 'now').mockReturnValue(deadline - 1)
    vi.advanceTimersByTime(LEASE)
    expect(restated).toEqual([])

    wallClock.mockReturnValue(deadline)
    vi.advanceTimersByTime(1)

    expect(restated.map((row) => row.payload.state)).toEqual(['done'])
    wallClock.mockRestore()
  })

  it("restates under the stored row's launch token and owner, as a row with no hook event", () => {
    const { post, restated } = host()
    const tokened = (payload: Record<string, unknown>) =>
      post(payload, PANE_KEY, { launchToken: 'launch-1' })
    tokened(bashLaunch)
    tokened(stop([]))

    vi.advanceTimersByTime(LEASE)

    expect(restated[0]).toMatchObject({ launchToken: 'launch-1', payload: { state: 'done' } })
    expect(restated[0].hookEventName).toBeUndefined()
  })

  it('keeps the cancel verdict readable by older clients when a cancelled turn settles', () => {
    const { state, post, restated, store, arm } = host()
    post(asyncLaunch('a1'))
    post(subagentStop('a1'))
    // The server's Ctrl+C inference: the turn is cancelled, the owed notification holds the row.
    const cancelled = markClaudeLeadTurnInterrupted(state, PANE_KEY)
    const row = state.lastStatusByPaneKey.get(PANE_KEY)!
    store({ ...row, payload: { ...row.payload, ...cancelled } })
    arm()
    expect(cancelled.state).toBe('working')

    vi.advanceTimersByTime(LEASE)

    expect(restated[0].payload).toMatchObject({ state: 'done', interrupted: true })
  })

  it('does not run the lease while the main agent is in a turn', () => {
    const { post, restated } = host()
    post(subagentStart('a1'))
    post(asyncLaunch('a1'))
    post(subagentStop('a1'))

    // The notification stays queued behind a long foreground tool.
    vi.advanceTimersByTime(LEASE * 5)
    const stopped = post(stop([]))

    expect(restated).toEqual([])
    expect(stopped?.payload.state).toBe('working')
    vi.advanceTimersByTime(LEASE)
    expect(restated.map((row) => row.payload.state)).toEqual(['done'])
  })

  it('gives a task that ends long after the main agent went idle its own full lease', () => {
    const { post, restated } = host()
    post(subagentStart('a1'))
    post(asyncLaunch('a1'))
    post(stop([runningAgent('a1')]))

    // The reported shape: the sub-agent outlives the main agent's turn by minutes.
    vi.advanceTimersByTime(LEASE * 5)
    const ended = post(subagentStop('a1'))

    expect(ended?.payload.state).toBe('working')
    vi.advanceTimersByTime(LEASE - 1)
    expect(restated).toEqual([])
    vi.advanceTimersByTime(1)
    expect(restated.map((row) => row.payload.state)).toEqual(['done'])
  })

  it('stops waiting on the next hook too, when no timer restated the pane', () => {
    const { post, timers } = shellGoneUnannounced()
    timers.clearAll()
    vi.advanceTimersByTime(LEASE)

    // Claude's prompt-suggestion helper: an unannounced SubagentStop after every main-agent Stop.
    expect(post(subagentStop('ahelper'))?.payload.state).toBe('done')
  })

  it('does not wait again for a notification it already gave up on', () => {
    const { post } = shellGoneUnannounced()
    vi.advanceTimersByTime(LEASE)

    post(prompt('one more thing'))

    expect(post(stop([]))?.payload.state).toBe('done')
  })

  it('says nothing when the notification arrived in time', () => {
    const { post, restated } = shellGoneUnannounced()
    post(notified('b1'))
    post(stop([]))

    vi.advanceTimersByTime(LEASE * 2)

    expect(restated).toEqual([])
  })

  it.each([
    [
      'the pane closes',
      (state: ReturnType<typeof createHookListenerState>) => clearPaneCacheState(state, PANE_KEY)
    ],
    ['Claude starts a new session', undefined]
  ] as const)('drops what was owed when %s', (_label, close) => {
    const { state, post, restated } = shellGoneUnannounced()
    if (close) {
      close(state)
    } else {
      post({ hook_event_name: 'SessionStart', source: 'clear' })
    }
    post(prompt('fresh start'))

    expect(post(stop([]))?.payload.state).toBe('done')
    vi.advanceTimersByTime(LEASE)
    expect(restated).toEqual([])
  })

  it('keeps what is owed when the pane moves to another key', () => {
    const { state, post } = shellGoneUnannounced()
    movePaneCacheState(state, PANE_KEY, MOVED_PANE_KEY)

    expect(post(stop([]), MOVED_PANE_KEY)?.payload.state).toBe('working')
  })
})

describe('out-of-order Claude child notifications', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const notification = prompt('<task-notification><task-id>a1</task-id><status>completed</status>')
  const launch = {
    hook_event_name: 'PostToolUse',
    tool_name: 'Agent',
    tool_response: { isAsync: true, agentId: 'a1' }
  }
  const start = { hook_event_name: 'SubagentStart', agent_id: 'a1' }
  const end = subagentStop('a1')
  const launched = (state: ReturnType<typeof listener>['state']) =>
    state.claudeLaunchedBackgroundTasksByPaneKey.get(PANE_KEY)
  const wakeupAfterStop = (post: ReturnType<typeof listener>['post']) =>
    post(stop([]))?.payload.claudeTaskWakeupPending

  it.each(['unknown', 'restored', 'wrong-session', 'unanchored'])(
    'does not turn %s child-end evidence into a main notification obligation',
    (evidence) => {
      const { state, post } = listener('delegate')
      if (evidence !== 'unknown') {
        post(start)
      }
      if (evidence === 'restored') {
        const child = state.claudeSubagentRosterByPaneKey.get(PANE_KEY)?.get('a1')
        if (child) {
          child.restoredFromSnapshot = true
        }
      } else if (evidence === 'unanchored') {
        state.claudeSessionOwnerByPaneKey.delete(PANE_KEY)
      }
      post({ ...end, ...(evidence === 'wrong-session' ? { session_id: 'old-session' } : {}) })
      expect(launched(state)?.has('a1')).not.toBe(true)
      post(launch)
      expect(wakeupAfterStop(post)).toBeUndefined()
    }
  )

  it.each(['unknown', 'restored'])(
    'does not use an %s child as an early notification receipt',
    (evidence) => {
      const { state, post } = listener('delegate')
      if (evidence === 'restored') {
        state.claudeSubagentRosterByPaneKey.set(
          PANE_KEY,
          new Map([['a1', { state: 'working', startedAt: Date.now(), restoredFromSnapshot: true }]])
        )
      }
      post(notification)
      expect(launched(state)?.has('a1')).not.toBe(true)
    }
  )

  it('keeps an unmatched nested child end provisional until its own main launch confirms it', () => {
    const { state, post } = listener('delegate')
    post(start)
    post(end)
    expect(launched(state)?.get('a1')?.launchUnconfirmed).toBe(true)
    expect(post(stop([]))?.payload.state).toBe('done')
    post(launch)
    expect(wakeupAfterStop(post)).toBe('notification')
  })

  it('does not refresh the observed end on duplicate end or parent launch posts', () => {
    const { state, post } = listener('delegate')
    post(start)
    post(end)
    const firstEnd = launched(state)?.get('a1')?.notificationOwedAt
    vi.advanceTimersByTime(5_000)
    post(end)
    post(launch)
    post(launch)
    expect(launched(state)?.get('a1')?.notificationOwedAt).toBe(firstEnd)
  })

  it.each(['before-end', 'after-end', 'after-launch'])(
    'preserves a delivered notification %s through late end/launch, and rearms a real same-id start',
    (order) => {
      const { post } = listener('delegate')
      post(start)
      if (order === 'after-launch') {
        post(launch)
      }
      if (order === 'before-end') {
        post(notification)
      }
      post(end)
      if (order !== 'before-end') {
        post(notification)
      }
      post(launch)
      post(end)
      expect(post(stop([]))?.payload.state).toBe('done')
      post(start)
      post(end)
      post(launch)
      expect(wakeupAfterStop(post)).toBe('notification')
    }
  )
})

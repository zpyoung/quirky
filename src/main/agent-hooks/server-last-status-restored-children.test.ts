import { describe, expect, it, vi } from 'vitest'
import type { AgentHookServer } from './server'
import { PANE, GOOD_PANE, RUNNING_SHELL } from './server.test-fixtures'
import { restartableHookServers } from './hook-server-restart-fixture'
import { postHook as post, relayStatus, statusRow as row } from './hook-status-row-fixture'

const STOP = { hook_event_name: 'Stop' }
const IDLE_STOP = { hook_event_name: 'Stop', background_tasks: [] }
const prompt = (text: string) => ({ hook_event_name: 'UserPromptSubmit', prompt: text })
const childStart = (id: string) => ({ hook_event_name: 'SubagentStart', agent_id: id })
const reviewerStart = (id: string) => ({ ...childStart(id), agent_type: 'reviewer' })
const childStop = (id: string) => ({ hook_event_name: 'SubagentStop', agent_id: id })
const child = (id: string, state?: 'working' | 'idle') =>
  expect.objectContaining(state ? { id, state } : { id })

const hooks = restartableHookServers('quirky-laststatus-')

async function postAll(server: AgentHookServer, ...payloads: Record<string, unknown>[]) {
  for (const payload of payloads) {
    await post(server, payload)
  }
}

const rosterSize = (server: AgentHookServer): number =>
  server._getStateForTests().claudeSubagentRosterByPaneKey.size

function expectUnconfirmed(server: AgentHookServer): void {
  expect(row(server)).toMatchObject({ state: 'working', restoredUnconfirmed: true })
}

function expectNotObservedThisRuntime(server: AgentHookServer): void {
  expect(server.getStatusChangeSnapshot()[0]?.observedInCurrentRuntime).toBe(false)
}

function expectConfirmedDone(server: AgentHookServer): void {
  expect(row(server)).toMatchObject({ state: 'done' })
  expect(row(server)?.restoredUnconfirmed).toBeUndefined()
}

describe('restored Claude child work', () => {
  it('restores hydrated nonterminal statuses as unconfirmed until a live event lands', async () => {
    const firstServer = await hooks.start()
    relayStatus(firstServer, {
      state: 'working',
      prompt: 'may finish offline',
      agentType: 'claude'
    })
    relayStatus(
      firstServer,
      { state: 'done', prompt: 'finished before restart', agentType: 'claude' },
      { paneKey: GOOD_PANE, tabId: 'tab-good' }
    )
    const server = await hooks.restart(firstServer)

    const listener = vi.fn()
    server.setListener(listener)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ paneKey: PANE, restoredUnconfirmed: true })
    )
    expect(row(server, PANE)).toMatchObject({ state: 'working', restoredUnconfirmed: true })
    // Why: `done` is a terminal fact — no later transition can have been missed, so it restores confirmed.
    expect(row(server, GOOD_PANE)?.restoredUnconfirmed).toBeUndefined()

    relayStatus(server, { state: 'done', prompt: 'confirmed live', agentType: 'codex' })
    const confirmed = row(server, PANE)
    expect(confirmed).toMatchObject({ state: 'done', prompt: 'confirmed live', agentType: 'codex' })
    expect(confirmed?.restoredUnconfirmed).toBeUndefined()
  })

  it('keeps an unknown post-restart child stop from confirming a stale working row', async () => {
    const server = await hooks.restartAfter(prompt('may finish offline'))
    const restored = row(server)
    expect(restored).toMatchObject({ state: 'working', restoredUnconfirmed: true })

    await post(server, childStop('a0000000000000001'))

    expect(row(server)).toEqual(restored)
    expect(rosterSize(server)).toBe(0)
  })

  it('waits for a lead boundary after a post-restart stop matches a restored child', async () => {
    const server = await hooks.restartAfter(reviewerStart('a0000000000000002'))
    const statusListener = vi.fn()
    server.subscribeEnrichedStatus(statusListener)
    expectUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('a0000000000000002')])

    await post(server, childStop('a0000000000000002'))

    expectUnconfirmed(server)
    expect(row(server)?.subagents).toBeUndefined()
    expectNotObservedThisRuntime(server)
    expect(rosterSize(server)).toBe(0)
    expect(statusListener).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ restoredUnconfirmed: true })
    )

    await post(server, IDLE_STOP)

    expectConfirmedDone(server)
    expect(row(server)?.subagents).toBeUndefined()
    expect(statusListener).toHaveBeenCalledTimes(2)
  })

  it('does not resurrect a matched restored child across a second restart', async () => {
    const secondServer = await hooks.restartAfter(reviewerStart('a0000000000000012'))
    await post(secondServer, childStop('a0000000000000012'))
    expectUnconfirmed(secondServer)
    expect(row(secondServer)?.subagents).toBeUndefined()
    const thirdServer = await hooks.restart(secondServer)

    expect(rosterSize(thirdServer)).toBe(0)
    await post(thirdServer, STOP)

    expectConfirmedDone(thirdServer)
  })

  it('keeps a legacy Stop unconfirmed when only a restored child gates it', async () => {
    const server = await hooks.restartAfter(reviewerStart('a0000000000000013'))
    await post(server, STOP)

    expectUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('a0000000000000013')])
    expectNotObservedThisRuntime(server)
  })

  it('does not confirm restored child work from an unrelated stop', async () => {
    const server = await hooks.restartAfter(reviewerStart('a0000000000000003'))
    const restored = row(server)
    expect(restored).toMatchObject({ state: 'working', restoredUnconfirmed: true })

    await post(server, childStop('a0000000000000004'))

    expect(row(server)).toEqual(restored)
  })

  it('keeps an unmatched restored child unconfirmed after current-runtime work drains', async () => {
    const server = await hooks.restartAfter(reviewerStart('a0000000000000005'))
    await post(server, reviewerStart('a0000000000000006'))
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()

    await post(server, childStop('a0000000000000006'))
    expectUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('a0000000000000005')])
    expectNotObservedThisRuntime(server)

    await post(server, childStop('a0000000000000005'))
    expectUnconfirmed(server)
    expect(rosterSize(server)).toBe(0)

    await post(server, IDLE_STOP)

    expectConfirmedDone(server)
    expect(row(server)?.subagents).toBeUndefined()
  })

  it('waits for a lead boundary after a post-restart idle matches a restored teammate', async () => {
    const server = await hooks.restartAfter(reviewerStart('areviewer-6d3cb5b5'))
    expectUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('areviewer-6d3cb5b5')])

    await post(server, { hook_event_name: 'TeammateIdle', teammate_name: 'reviewer' })

    expectUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('areviewer-6d3cb5b5', 'idle')])
    expectNotObservedThisRuntime(server)

    await post(server, {
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'treviewer', type: 'teammate', status: 'running' }]
    })

    expectConfirmedDone(server)
    expect(row(server)?.subagents).toEqual([child('areviewer-6d3cb5b5', 'idle')])
  })
})

describe('persisted Claude lead boundaries', () => {
  const mainAgentState = (server: AgentHookServer): string | undefined =>
    row(server)?.mainAgent?.state

  function expectStillUnconfirmed(server: AgentHookServer): void {
    expectUnconfirmed(server)
    expectNotObservedThisRuntime(server)
  }

  it('keeps a restored-only child unconfirmed after a done lead and live sibling drain', async () => {
    const server = await hooks.restartAfter(childStart('arestored-child'))
    await postAll(server, prompt('continue after restart'), childStart('alive-sibling'), STOP)
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()

    await post(server, childStop('alive-sibling'))

    expectStillUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('arestored-child')])
  })

  it('restores a persisted lead boundary before its last child stops', async () => {
    const firstServer = await hooks.start()
    await postAll(firstServer, prompt('finish after child'), childStart('arestored-child'), {
      ...STOP,
      last_assistant_message: 'Lead finished.'
    })
    expect(row(firstServer)).toMatchObject({
      state: 'working',
      prompt: 'finish after child',
      lastAssistantMessage: 'Lead finished.',
      subagents: [child('arestored-child', 'working')]
    })
    const turnCompletedAt = row(firstServer)?.turnCompletedAt
    expect(turnCompletedAt).toEqual(expect.any(Number))
    expect(firstServer._getStateForTests().lastStatusByPaneKey.get(PANE)?.hookEventName).toBe(
      'Stop'
    )
    const server = await hooks.restart(firstServer)

    await post(server, childStop('arestored-child'))

    expect(row(server)).toMatchObject({
      state: 'done',
      agentType: 'claude',
      prompt: 'finish after child',
      lastAssistantMessage: 'Lead finished.',
      turnCompletedAt
    })
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()
    expect(row(server)?.subagents).toBeUndefined()
  })

  it('keeps a persisted child boundary across an OSC repaint and restart', async () => {
    const secondServer = await hooks.restartAfter(
      prompt('finish after child'),
      childStart('arestored-child'),
      STOP
    )
    secondServer.ingestTerminalStatus({
      paneKey: PANE,
      connectionId: null,
      payload: { state: 'working', prompt: '', agentType: 'claude' }
    })
    const server = await hooks.restart(secondServer)

    await post(server, childStop('arestored-child'))

    expect(row(server)).toMatchObject({
      state: 'done',
      agentType: 'claude',
      turnCompletedAt: expect.any(Number)
    })
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()
  })

  it('preserves a persisted lead boundary across sibling drain', async () => {
    const firstServer = await hooks.start()
    await postAll(
      firstServer,
      prompt('finish after siblings'),
      childStart('achilda'),
      childStart('achildb'),
      STOP
    )
    expect(row(firstServer)?.state).toBe('working')
    expect(mainAgentState(firstServer)).toBe('done')
    await post(firstServer, childStop('achilda'))
    expect(row(firstServer)?.state).toBe('working')
    expect(mainAgentState(firstServer)).toBe('done')
    const server = await hooks.restart(firstServer)

    await post(server, childStop('achildb'))

    expect(row(server)).toMatchObject({ state: 'done', agentType: 'claude' })
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()
    expect(row(server)?.subagents).toBeUndefined()
  })

  it('keeps a persisted lead boundary unconfirmed after an unrelated child stop', async () => {
    const server = await hooks.restartAfter(
      prompt('ignore unrelated stop'),
      childStart('arestored-child'),
      STOP
    )
    await post(server, childStop('aunrelated'))

    expectStillUnconfirmed(server)
    expect(row(server)?.subagents).toEqual([child('arestored-child', 'working')])
  })

  it('invalidates a persisted lead boundary behind a sticky child permission', async () => {
    const firstServer = await hooks.start()
    await postAll(
      firstServer,
      prompt('resume after stop'),
      childStart('achilda'),
      childStart('achildb'),
      STOP,
      {
        hook_event_name: 'PermissionRequest',
        agent_id: 'achilda',
        tool_name: 'Bash',
        tool_input: { command: 'false' }
      },
      { hook_event_name: 'PreToolUse', tool_name: 'Read' }
    )
    expect(row(firstServer)).toMatchObject({ state: 'waiting', toolName: 'Bash' })
    expect(mainAgentState(firstServer)).toBe('working')
    await post(firstServer, childStop('achilda'))
    expect(mainAgentState(firstServer)).toBe('working')
    const server = await hooks.restart(firstServer)

    await post(server, childStop('achildb'))

    expectStillUnconfirmed(server)
  })

  it('keeps a restored lead boundary unconfirmed when background work was running', async () => {
    const server = await hooks.restartAfter(
      prompt('finish background work'),
      childStart('arestored-child'),
      {
        ...STOP,
        background_tasks: [
          { id: 'arestored-child', type: 'subagent', status: 'running' },
          RUNNING_SHELL
        ]
      }
    )
    await post(server, childStop('arestored-child'))

    expectStillUnconfirmed(server)
  })
})

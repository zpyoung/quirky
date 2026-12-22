import { describe, expect, it } from 'vitest'
import type { AgentHookServer } from './server'
import { recentTs, PANE, RUNNING_SHELL } from './server.test-fixtures'
import { restartableHookServers } from './hook-server-restart-fixture'
import {
  baselineOf,
  inferInterrupt,
  postHook as post,
  statusRow as row
} from './hook-status-row-fixture'

const CHILD_PERMISSION = {
  hook_event_name: 'PermissionRequest',
  agent_id: 'achild-a',
  tool_name: 'Bash',
  tool_input: { command: 'rm scratch' }
}
const APPROVED_TOOL = {
  hook_event_name: 'PreToolUse',
  agent_id: 'achild-a',
  tool_name: 'Bash',
  tool_input: { command: 'rm scratch' },
  tool_use_id: 'toolu-approved'
}
const CHILD_QUESTION = {
  hook_event_name: 'PreToolUse',
  agent_id: 'achild-a',
  tool_name: 'AskUserQuestion',
  tool_use_id: 'toolu-question'
}
const STOP_WITH_SHELL = {
  hook_event_name: 'Stop',
  background_tasks: [{ id: 'achild-a', type: 'subagent', status: 'running' }, RUNNING_SHELL]
}
const prompt = (text: string) => ({ hook_event_name: 'UserPromptSubmit', prompt: text })
const childStart = (id: string) => ({ hook_event_name: 'SubagentStart', agent_id: id })
const childStop = (id: string) => ({ hook_event_name: 'SubagentStop', agent_id: id })

const hooks = restartableHookServers('quirky-child-held-main-agent-')

async function postAll(server: AgentHookServer, ...payloads: Record<string, unknown>[]) {
  for (const payload of payloads) {
    await post(server, payload)
  }
}

async function settleMainAgentBeside(server: AgentHookServer, childIds: string[]): Promise<void> {
  await postAll(server, prompt('delegate'), ...childIds.map(childStart), {
    hook_event_name: 'Stop'
  })
}

function answerQuestion(server: AgentHookServer): boolean {
  return server.inferQuestionAnswered(baselineOf(row(server)))
}

// A Claude row whose main agent settled while child agents still work (or wait on a prompt) is
// decided by the row's `mainAgent` fact: OSC cannot settle it, and restart restores the settled
// main agent so the children's own lifecycle hooks can.
describe('Claude rows held open by child agents', () => {
  function oscDone(server: AgentHookServer): void {
    server.ingestTerminalStatus({
      paneKey: PANE,
      connectionId: null,
      payload: { state: 'done', prompt: '', agentType: 'claude' }
    })
  }

  it('keeps a child permission prompt visible when OSC reports done', async () => {
    const server = await hooks.start()
    await settleMainAgentBeside(server, ['achild-a'])
    await post(server, CHILD_PERMISSION)
    oscDone(server)

    expect(row(server)).toMatchObject({
      state: 'waiting',
      toolName: 'Bash',
      mainAgent: { state: 'done' }
    })
  })

  it('keeps a child-held working row when OSC reports done', async () => {
    const server = await hooks.start()
    await settleMainAgentBeside(server, ['achild-a'])
    oscDone(server)

    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' },
      subagents: [expect.objectContaining({ id: 'achild-a', state: 'working' })]
    })
  })

  it('settles a restored child permission wait once the child is approved and stops', async () => {
    let server = await hooks.start()
    await settleMainAgentBeside(server, ['achild-a'])
    await post(server, CHILD_PERMISSION)
    server = await hooks.restart(server)

    await post(server, APPROVED_TOOL)
    expect(row(server)?.state).toBe('working')
    await post(server, childStop('achild-a'))

    expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
    expect(row(server)?.restoredUnconfirmed).toBeUndefined()
  })

  it.each([
    { name: 'drained row', earlier: ['achild-a'] },
    { name: 'plain done row', earlier: [] }
  ])('settles a restored $name after a later child starts and stops', async ({ earlier }) => {
    let server = await hooks.start()
    await settleMainAgentBeside(server, earlier)
    await postAll(server, ...earlier.map(childStop))
    server = await hooks.restart(server)

    await post(server, childStart('achild-b'))
    expect(row(server)?.state).toBe('working')
    await post(server, childStop('achild-b'))

    expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
  })

  it('pushes the held child permission row when the main agent behind it changes', async () => {
    const server = await hooks.start()
    await settleMainAgentBeside(server, ['achild-a'])
    await post(server, CHILD_PERMISSION)
    const pushed: { state: string; mainAgent?: { state: string } }[] = []
    server.subscribeEnrichedStatus((enriched) => pushed.push(enriched.payload))
    await post(server, { hook_event_name: 'PreToolUse', tool_name: 'Read' })
    expect(pushed).toEqual([
      expect.objectContaining({
        state: 'waiting',
        mainAgent: expect.objectContaining({ state: 'working' })
      })
    ])
    // The main agent keeps working: nothing it publishes changed, so nothing is pushed.
    await post(server, { hook_event_name: 'PreToolUse', tool_name: 'Grep' })
    expect(pushed).toHaveLength(1)
  })

  it('does not settle a restored row whose main agent resumed behind a child permission', async () => {
    let server = await hooks.start()
    await settleMainAgentBeside(server, ['achild-a', 'achild-b'])
    await postAll(server, CHILD_PERMISSION, { hook_event_name: 'PreToolUse', tool_name: 'Read' })
    expect(row(server)).toMatchObject({
      state: 'waiting',
      toolName: 'Bash',
      mainAgent: { state: 'working' }
    })
    server = await hooks.restart(server)
    await postAll(server, childStop('achild-a'), childStop('achild-b'))

    expect(row(server)).toMatchObject({ state: 'working', restoredUnconfirmed: true })
  })

  it('does not settle a restored row a running shell held beside its child', async () => {
    const server = await hooks.restartAfter(
      prompt('delegate'),
      childStart('achild-a'),
      STOP_WITH_SHELL
    )
    await post(server, childStop('achild-a'))

    expect(row(server)).toMatchObject({ state: 'working', restoredUnconfirmed: true })
  })

  it('does not settle a restored row whose main agent left a shell running behind a child permission', async () => {
    let server = await hooks.start()
    await postAll(
      server,
      prompt('delegate'),
      childStart('achild-a'),
      CHILD_PERMISSION,
      STOP_WITH_SHELL
    )
    expect(row(server)).toMatchObject({ state: 'waiting', mainAgent: { state: 'done' } })
    server = await hooks.restart(server)
    await postAll(server, APPROVED_TOOL, childStop('achild-a'))

    expect(row(server)?.state).toBe('working')
  })

  it('keeps a row open for the shell a main agent left behind a child permission', async () => {
    const server = await hooks.start()
    await postAll(
      server,
      prompt('delegate'),
      childStart('achild-a'),
      CHILD_PERMISSION,
      STOP_WITH_SHELL,
      APPROVED_TOOL,
      childStop('achild-a')
    )

    expect(row(server)?.state).toBe('working')
  })

  it('settles a restored row after an inferred child answer when no shell ran', async () => {
    let server = await hooks.start()
    await settleMainAgentBeside(server, ['achild-a'])
    await post(server, CHILD_QUESTION)
    expect(answerQuestion(server)).toBe(true)
    server = await hooks.restart(server)
    await post(server, childStop('achild-a'))

    expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
  })

  // The shell fact rides beside `mainAgent`; a row rewritten without it would read as shell-free.
  async function expectShellHeldRowStaysOpenAfterRestart(
    server: AgentHookServer,
    childEvents: Record<string, unknown>[]
  ): Promise<void> {
    const restarted = await hooks.restart(server)
    await postAll(restarted, ...childEvents)
    expect(row(restarted)?.state).toBe('working')
  }

  it('keeps the shell fact when OSC repaints a shell-held row', async () => {
    const server = await hooks.start()
    await postAll(server, prompt('build in background'), {
      hook_event_name: 'Stop',
      background_tasks: [RUNNING_SHELL]
    })
    server.ingestTerminalStatus({
      paneKey: PANE,
      connectionId: null,
      payload: { state: 'working', prompt: 'title text', agentType: 'claude' }
    })
    expect(row(server)).toMatchObject({ state: 'working', prompt: 'title text' })

    await expectShellHeldRowStaysOpenAfterRestart(server, [
      childStart('achild-b'),
      childStop('achild-b')
    ])
  })

  it('keeps the shell fact when an answered child question is inferred', async () => {
    const server = await hooks.start()
    await postAll(
      server,
      prompt('delegate'),
      childStart('achild-a'),
      STOP_WITH_SHELL,
      CHILD_QUESTION
    )
    expect(row(server)).toMatchObject({ state: 'waiting', toolName: 'AskUserQuestion' })
    expect(answerQuestion(server)).toBe(true)
    expect(row(server)).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })

    await expectShellHeldRowStaysOpenAfterRestart(server, [childStop('achild-a')])
  })
})

// The main agent fact rides inside the persisted payload. Without these pins the field would look
// shipped while dying at every restart: hydration rebuilds only the fields it is taught.
describe('The main agent fact across a restart', () => {
  function writeEntry(entry: Record<string, unknown>): void {
    hooks.writeLastStatus({ [PANE]: { paneKey: PANE, tabId: 'tab-1', ...entry } })
  }

  async function startWithEntry(entry: Record<string, unknown>): Promise<AgentHookServer> {
    writeEntry(entry)
    return hooks.start()
  }

  it('round-trips a settled main agent held open by a child through disk and back', async () => {
    const firstServer = await hooks.start()
    await postAll(firstServer, prompt('finish after child'), childStart('arestored-child'), {
      hook_event_name: 'Stop',
      is_interrupt: true
    })
    const live = row(firstServer)
    expect(live).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: expect.any(Number) }
    })
    firstServer.flushStatusPersistSync()
    firstServer.stop()
    const file = hooks.readLastStatus()
    expect(file.entries[PANE].payload.mainAgent).toEqual(live?.mainAgent)
    expect(file.entries[PANE]).not.toHaveProperty('claudeLeadBoundaryChildOnly')

    const server = await hooks.start()
    expect(row(server)).toMatchObject({
      state: 'working',
      restoredUnconfirmed: true,
      mainAgent: live?.mainAgent
    })
    // The seeded main agent record is what lets the child's drain settle the pane, verdict intact.
    await post(server, childStop('arestored-child'))
    expect(row(server)).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: {
        state: 'done',
        outcome: 'cancellation',
        stateStartedAt: live?.mainAgent?.stateStartedAt
      }
    })
  })

  // Current Claude sends no hook on a cancel, so the inferred Ctrl+C is the path users take.
  it('round-trips an inferred cancel held open by a child through disk and back', async () => {
    const firstServer = await hooks.start()
    await postAll(firstServer, prompt('finish after child'), childStart('arestored-child'))
    expect(inferInterrupt(firstServer)).toBe(true)
    expect(row(firstServer)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
    const server = await hooks.restart(firstServer)

    await post(server, childStop('arestored-child'))
    expect(row(server)).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
  })

  it('maps the legacy child-only flag onto an absent main agent, dated by the turn end', async () => {
    const receivedAt = recentTs()
    const server = await startWithEntry({
      receivedAt,
      stateStartedAt: receivedAt - 5_000,
      claudeLeadBoundaryChildOnly: true,
      payload: {
        state: 'working',
        prompt: 'legacy row',
        agentType: 'claude',
        turnCompletedAt: receivedAt - 1_000,
        subagents: [{ id: 'arestored-child', state: 'working', startedAt: receivedAt - 4_000 }]
      }
    })
    expect(row(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', stateStartedAt: receivedAt - 1_000 }
    })
    await post(server, childStop('arestored-child'))
    expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
  })

  it.each([
    ['a child permission wait', 'waiting', ['PreToolUse', 'SubagentStop']],
    ['a drained row', 'done', ['SubagentStart', 'SubagentStop']]
  ] as const)(
    'settles a legacy flagged row holding %s once its child finishes',
    async (_heldRow, state, childEvents) => {
      const receivedAt = recentTs()
      const server = await startWithEntry({
        receivedAt,
        stateStartedAt: receivedAt - 5_000,
        claudeLeadBoundaryChildOnly: true,
        payload: {
          state,
          prompt: 'legacy row',
          agentType: 'claude',
          ...(state === 'waiting'
            ? {
                toolName: 'Bash',
                subagents: [{ id: 'achild', state: 'working', startedAt: receivedAt - 4_000 }]
              }
            : {})
        }
      })
      for (const hookEventName of childEvents) {
        await post(server, {
          hook_event_name: hookEventName,
          agent_id: 'achild',
          ...(hookEventName === 'PreToolUse'
            ? { tool_name: 'Bash', tool_use_id: 'toolu-approved' }
            : {})
        })
      }
      expect(row(server)).toMatchObject({ state: 'done', mainAgent: { state: 'done' } })
    }
  )

  it('does not restore a settled main agent from a row that does not say whether a shell ran', async () => {
    const receivedAt = recentTs()
    const server = await startWithEntry({
      receivedAt,
      stateStartedAt: receivedAt - 5_000,
      payload: {
        state: 'working',
        prompt: 'unknown shell',
        agentType: 'claude',
        mainAgent: { state: 'done', stateStartedAt: receivedAt - 2_000 },
        subagents: [{ id: 'achild', state: 'working', startedAt: receivedAt - 4_000 }]
      }
    })
    await post(server, childStop('achild'))

    expect(row(server)).toMatchObject({ state: 'working', restoredUnconfirmed: true })
  })

  it('prefers a persisted main agent over the legacy flag when a row carries both', async () => {
    const receivedAt = recentTs()
    const mainAgent = { state: 'done', outcome: 'cancellation', stateStartedAt: receivedAt - 2_000 }
    const server = await startWithEntry({
      receivedAt,
      stateStartedAt: receivedAt - 5_000,
      claudeLeadBoundaryChildOnly: true,
      payload: {
        state: 'working',
        prompt: 'both',
        agentType: 'claude',
        turnCompletedAt: receivedAt - 1_000,
        mainAgent,
        subagents: [{ id: 'arestored-child', state: 'working', startedAt: receivedAt - 4_000 }]
      }
    })
    expect(row(server)?.mainAgent).toEqual(mainAgent)
  })

  it('drops a malformed persisted main agent and keeps the row', async () => {
    const receivedAt = recentTs()
    const server = await startWithEntry({
      receivedAt,
      stateStartedAt: receivedAt - 5_000,
      payload: { state: 'done', prompt: 'survived', agentType: 'claude', mainAgent: 'done' }
    })
    expect(row(server)).toMatchObject({ state: 'done', prompt: 'survived' })
    expect(row(server)?.mainAgent).toBeUndefined()
  })

  it('never invents a main agent for a non-Claude row from the legacy flag', async () => {
    const receivedAt = recentTs()
    const server = await startWithEntry({
      receivedAt,
      stateStartedAt: receivedAt - 5_000,
      claudeLeadBoundaryChildOnly: true,
      payload: { state: 'working', prompt: 'codex row', agentType: 'codex' }
    })
    expect(row(server)?.mainAgent).toBeUndefined()
  })
})

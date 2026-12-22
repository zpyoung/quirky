beforeEach(() => {
  _internals.resetCachesForTests()
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, agentHookServer, _internals } from './server'
import { buildBody, PANE } from './server.test-fixtures'
import { inferInterrupt, postHook } from './hook-status-row-fixture'

afterEach(() => {
  vi.restoreAllMocks()
})

function normalize(source: 'pi' | 'omp', payload: Record<string, unknown>) {
  return _internals.normalizeHookPayload(source, buildBody(payload), 'production')
}

const beforeAgent = (prompt: string) => ({ hook_event_name: 'before_agent_start', prompt })
const assistantMessage = (text: string) => ({
  hook_event_name: 'message_end',
  role: 'assistant',
  text
})

describe('Pi hook normalization', () => {
  it('carries the model an OMP post stamps on the pane status', () => {
    const started = normalize('omp', {
      hook_event_name: 'before_agent_start',
      prompt: 'status for omp',
      model: 'deepseek/deepseek-v4-pro',
      model_switch_command: 'quirky-model'
    })
    expect(started?.payload).toMatchObject({
      state: 'working',
      agentType: 'omp',
      model: 'deepseek/deepseek-v4-pro',
      modelSwitchCommand: 'quirky-model'
    })

    // Pi posts carry no model, and none is invented for them.
    const pi = normalize('pi', beforeAgent('status for pi'))
    expect(pi?.payload.model).toBeUndefined()
  })

  it('model_select re-emits the last OMP status under the new model', () => {
    const started = normalize('omp', {
      hook_event_name: 'agent_end',
      prompt: 'status for omp',
      model: 'deepseek/deepseek-v4-pro'
    })
    expect(started).not.toBeNull()
    if (!started) {
      throw new Error('expected OMP agent_end to normalize')
    }
    agentHookServer.ingestRemote(
      {
        paneKey: started.paneKey,
        tabId: started.tabId,
        worktreeId: started.worktreeId,
        payload: started.payload
      },
      'conn-1'
    )

    const switched = normalize('omp', {
      hook_event_name: 'model_select',
      model: 'minimax-cn/MiniMax-M3'
    })
    // Why: a switch between turns changes the model, never the state or the prompt.
    expect(switched?.payload).toMatchObject({
      state: 'done',
      prompt: 'status for omp',
      agentType: 'omp',
      model: 'minimax-cn/MiniMax-M3'
    })
  })

  it('model_select before any status has nothing to describe', () => {
    expect(
      normalize('omp', { hook_event_name: 'model_select', model: 'minimax-cn/MiniMax-M3' })
    ).toBeNull()
    expect(normalize('omp', { hook_event_name: 'model_select' })).toBeNull()
  })

  it('before_agent_start maps to working and captures the prompt', () => {
    const result = normalize('pi', beforeAgent('rename this fn'))
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.agentType).toBe('pi')
    expect(result?.payload.prompt).toBe('rename this fn')
  })

  it('OMP uses Pi-compatible events but keeps OMP agent attribution', () => {
    const started = normalize('omp', beforeAgent('status for omp'))
    expect(started?.payload).toMatchObject({
      state: 'working',
      prompt: 'status for omp',
      agentType: 'omp'
    })

    const done = normalize('omp', { hook_event_name: 'agent_end' })
    expect(done?.payload).toMatchObject({
      state: 'done',
      prompt: 'status for omp',
      agentType: 'omp'
    })
  })

  it('agent_start without a prompt keeps the cached prompt from the current turn', () => {
    normalize('pi', beforeAgent('first prompt'))
    const result = normalize('pi', { hook_event_name: 'agent_start' })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.prompt).toBe('first prompt')
  })

  it('before_agent_start clears the previous turn’s tool cache', () => {
    normalize('pi', {
      hook_event_name: 'tool_call',
      tool_name: 'bash',
      tool_input: { command: 'ls' }
    })
    const result = normalize('pi', beforeAgent('next'))
    expect(result?.payload.toolName).toBeUndefined()
    expect(result?.payload.toolInput).toBeUndefined()
  })

  it.each([
    {
      name: 'tool_call surfaces tool_name + tool_input preview',
      event: 'tool_call',
      tool: 'bash',
      input: { command: 'pnpm test' },
      preview: 'pnpm test'
    },
    {
      name: 'tool_execution_start also populates the tool preview',
      event: 'tool_execution_start',
      tool: 'read',
      input: { path: 'src/main/index.ts' },
      preview: 'src/main/index.ts'
    }
  ])('$name', ({ event, tool, input, preview }) => {
    const result = normalize('pi', { hook_event_name: event, tool_name: tool, tool_input: input })
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.toolName).toBe(tool)
    expect(result?.payload.toolInput).toBe(preview)
  })

  it('message_end (assistant) stays in working but captures lastAssistantMessage', () => {
    const result = normalize('pi', assistantMessage('Done — I refactored the helper.'))
    expect(result?.payload.state).toBe('working')
    expect(result?.payload.lastAssistantMessage).toBe('Done — I refactored the helper.')
  })

  it('message_end (user) is ignored', () => {
    const result = normalize('pi', { hook_event_name: 'message_end', role: 'user', text: 'hi' })
    // Why: pi captures the user prompt via before_agent_start, so a user-role message_end must not flip lastAssistantMessage.
    expect(result?.payload.lastAssistantMessage).toBeUndefined()
  })

  it('agent_end maps to done', () => {
    const result = normalize('pi', { hook_event_name: 'agent_end' })
    expect(result?.payload.state).toBe('done')
    expect(result?.payload.agentType).toBe('pi')
  })

  it('session_shutdown leaves a running Pi status intact', () => {
    const result = normalize('pi', { hook_event_name: 'session_shutdown' })
    // Why: Pi emits shutdown on reload/replace while the PTY stays alive; only agent_end proves turn completion.
    expect(result).toBeNull()
  })

  it('done preserves the cached lastAssistantMessage from a prior message_end', () => {
    normalize('pi', assistantMessage('final reply'))
    const result = normalize('pi', { hook_event_name: 'agent_end' })
    expect(result?.payload.lastAssistantMessage).toBe('final reply')
  })

  it('unknown event names are dropped', () => {
    const result = normalize('pi', { hook_event_name: 'never_heard_of_it' })
    expect(result).toBeNull()
  })
})

const SCOUT = { id: 'run-scout', state: 'working', startedAt: 1_000, agentType: 'scout' }
const REVIEWER = {
  id: 'run-reviewer',
  state: 'working',
  startedAt: 2_000,
  agentType: 'reviewer',
  description: 'Review the diff'
}

let server: AgentHookServer

async function startServer(): Promise<void> {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
}

const post = (payload: Record<string, unknown>, source: 'pi' | 'omp' = 'pi') =>
  postHook(server, payload, source)

describe('Pi-family child rows through the hook lane', () => {
  beforeEach(startServer)
  afterEach(() => server.stop())

  it.each(['pi', 'omp'] as const)(
    'publishes the %s extension roster as the row subagents',
    async (source) => {
      await post(
        {
          hook_event_name: 'before_agent_start',
          prompt: 'fan out',
          subagents: [SCOUT, REVIEWER]
        },
        source
      )

      expect(server.getStatusSnapshot()).toEqual([
        expect.objectContaining({
          state: 'working',
          agentType: source,
          prompt: 'fan out',
          subagents: [SCOUT, REVIEWER]
        })
      ])
    }
  )

  it('restates the last row with the new roster when a child ends between lead events', async () => {
    await post({
      hook_event_name: 'before_agent_start',
      prompt: 'fan out',
      subagents: [SCOUT, REVIEWER]
    })
    await post({ hook_event_name: 'tool_execution_start', tool_name: 'bash' })
    await post({ hook_event_name: 'subagents_update', subagents: [REVIEWER] })

    const [row] = server.getStatusSnapshot()
    expect(row).toMatchObject({
      state: 'working',
      prompt: 'fan out',
      toolName: 'bash',
      subagents: [REVIEWER]
    })

    // Why: the roster is a full restatement, so an update without one clears every child row.
    await post({ hook_event_name: 'subagents_update' })
    expect(server.getStatusSnapshot()[0]).toMatchObject({ state: 'working', prompt: 'fan out' })
    expect(server.getStatusSnapshot()[0]?.subagents).toBeUndefined()
  })

  it('keeps an update from inventing a row or unhiding a resume placeholder', async () => {
    await post({ hook_event_name: 'subagents_update', subagents: [SCOUT] })
    expect(server.getStatusSnapshot()).toEqual([])

    await post({
      hook_event_name: 'session_start',
      session_id: 'pi-session-1',
      session_file: '/home/dev/.pi/agent/sessions/pi-session-1.jsonl'
    })
    await post({ hook_event_name: 'subagents_update', subagents: [SCOUT] })
    const [placeholder] = server.getStatusSnapshot()
    expect(placeholder).toMatchObject({ providerSessionOnly: true, state: 'done' })
    expect(placeholder?.subagents).toBeUndefined()

    // Why: the same guard covers Pi's model_select, which shares this path.
    await post({ hook_event_name: 'model_select', model: 'anthropic/claude-opus-5' })
    expect(server.getStatusSnapshot()[0]).toMatchObject({ providerSessionOnly: true })
    expect(server.getStatusSnapshot()[0]?.model).toBeUndefined()
  })

  it('records a run its session ended as a session boundary, not a completion', async () => {
    await post(beforeAgent('fan out'))
    await post({ hook_event_name: 'agent_end', session_boundary: true })
    expect(server.getStatusSnapshot()[0]).toMatchObject({ state: 'done', sessionBoundary: true })

    await post(beforeAgent('again'))
    await post({ hook_event_name: 'agent_end' })
    expect(server.getStatusSnapshot()[0]?.sessionBoundary).toBeUndefined()
  })

  it('never lets one agent restate another agent row', async () => {
    await post(beforeAgent('pi turn'))
    await post({ hook_event_name: 'subagents_update', subagents: [SCOUT] }, 'omp')

    const [row] = server.getStatusSnapshot()
    expect(row).toMatchObject({ agentType: 'pi', prompt: 'pi turn' })
    expect(row?.subagents).toBeUndefined()
  })
})

// Why: publishing a roster for Pi puts its panes on the same child-work guard Claude and Codex
// already sit behind, which changes what Ctrl+C records. Pinned here so the next change to the
// guard — or to the extension, once it reports a main-agent state of its own — has to face it.
describe('a Pi cancel beside a live child row', () => {
  beforeEach(startServer)
  afterEach(() => server.stop())

  const startTurn = (subagents?: Record<string, unknown>[]) =>
    post({ ...beforeAgent('fan out'), ...(subagents ? { subagents } : {}) })

  const pressCtrlC = (): boolean => inferInterrupt(server)

  it('still settles a stopped row when the pane has no children', async () => {
    await startTurn()

    expect(pressCtrlC()).toBe(true)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'done',
      interrupted: true,
      mainAgent: { state: 'done', outcome: 'cancellation' }
    })
  })

  // Why: without a main-agent state from the extension, Quirky cannot tell a cancelled turn from
  // Ctrl+C at the idle prompt of a lead that children alone hold open — where it cancels nothing.
  // It keeps the live row rather than claiming a cancellation the children contradict.
  it('leaves the working row alone while a child still runs', async () => {
    await startTurn([{ id: 'run-scout', state: 'working', startedAt: 1_000, agentType: 'scout' }])

    expect(pressCtrlC()).toBe(false)
    const row = server.getStatusSnapshotForPane(PANE)[0]
    expect(row).toMatchObject({
      state: 'working',
      subagents: [expect.objectContaining({ id: 'run-scout' })]
    })
    expect(row?.interrupted).toBeUndefined()
    expect(row?.mainAgent).toBeUndefined()
  })
})

describe('a Pi compaction that tails a finished reply', () => {
  const turn_completed_at = 1_700_000_005_000
  beforeEach(startServer)
  afterEach(() => server.stop())

  it('keeps the reply finish time from the compaction rows through settle', async () => {
    await post(beforeAgent('summarize'))
    await post({ hook_event_name: 'message_end', role: 'assistant', text: 'Summary ready.' })
    await post({ hook_event_name: 'compaction_start', turn_completed_at })
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      state: 'working',
      prompt: 'summarize',
      lastAssistantMessage: 'Summary ready.',
      turnCompletedAt: turn_completed_at
    })
    await post({ hook_event_name: 'agent_end', turn_completed_at })
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      state: 'done',
      turnCompletedAt: turn_completed_at
    })

    // The same prompt again is a new turn, not the finished one.
    await post(beforeAgent('summarize'))
    expect(server.getStatusSnapshot()[0]?.state).toBe('working')
    expect(server.getStatusSnapshot()[0]?.turnCompletedAt).toBeUndefined()
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInterruptInputIntent } from '../../shared/agent-interrupt-intent'
import type { EnrichedAgentHookEventPayload } from './server/server-types'
import { AgentHookServer, _internals } from './server'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  pressKey,
  startHookServer
} from './server-hook-rig.test-fixture'

type HookRow = {
  source: string
  hookEventName: string
  state: 'working' | 'waiting' | 'done'
  prompt: string
  agentType: string
  toolName?: string
  interrupted?: boolean
  subagents?: { id: string; state: string; startedAt: number }[]
}

function ingest(server: AgentHookServer, row: HookRow): void {
  const { source, hookEventName, ...payload } = row
  server.ingestRemote(
    {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      source,
      hookEventName,
      payload
    },
    'conn-1'
  )
}

// pressKey sends the request `createAgentInterruptInference` emits after its settle window; its shape
// is pinned on the renderer side by agent-interrupt-inference.test.ts, since tsconfig.node.json maps
// neither `@/` nor renderer sources.
function collectPublishedStates(server: AgentHookServer): EnrichedAgentHookEventPayload[] {
  const published: EnrichedAgentHookEventPayload[] = []
  server.subscribeEnrichedStatus((payload) => published.push(payload))
  return published
}

beforeEach(() => {
  _internals.resetCachesForTests()
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
})

afterEach(() => {
  disposeHookRig()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const CLAUDE_TOOL: HookRow = {
  source: 'claude',
  hookEventName: 'PreToolUse',
  state: 'working',
  prompt: 'migrate the schema',
  agentType: 'claude',
  toolName: 'Bash'
}
const OMP_TOOL: HookRow = {
  source: 'omp',
  hookEventName: 'tool_execution_start',
  state: 'working',
  prompt: 'refactor the parser',
  agentType: 'omp'
}

function ingested(row: HookRow): AgentHookServer {
  const server = new AgentHookServer()
  ingest(server, row)
  return server
}

const current = (server: AgentHookServer) => server.getStatusSnapshotForPane(PANE)[0]

describe('navigation Escape during an open tool call', () => {
  it('leaves Claude working when Escape dismisses the /btw composer mid-tool (#13547)', () => {
    const server = ingested(CLAUDE_TOOL)
    const published = collectPublishedStates(server)

    vi.setSystemTime(1_200)
    expect(pressKey(server, 'plain-escape')).toBe(false)

    expect(current(server)).toMatchObject({
      state: 'working',
      toolName: 'Bash'
    })
    expect(published).toEqual([])
  })

  it('leaves OMP top-level work running when Escape closes a focused child or settings view (#9208)', () => {
    const server = ingested({ ...OMP_TOOL, toolName: 'shell' })
    const published = collectPublishedStates(server)

    vi.setSystemTime(1_200)
    expect(pressKey(server, 'plain-escape')).toBe(false)
    // Why: OMP's second Escape is more navigation, so even a double-press request must not infer.
    vi.setSystemTime(1_400)
    expect(pressKey(server, 'plain-escape', 2)).toBe(false)

    expect(current(server)).toMatchObject({
      state: 'working'
    })
    expect(published).toEqual([])
  })

  it('still settles an OMP main-view abort from the provider lifecycle', () => {
    const server = ingested(OMP_TOOL)
    vi.setSystemTime(1_200)
    expect(pressKey(server, 'plain-escape')).toBe(false)

    vi.setSystemTime(1_500)
    ingest(server, { ...OMP_TOOL, hookEventName: 'agent_end', state: 'done' })

    expect(current(server)).toMatchObject({
      state: 'done'
    })
  })

  it.each([
    ['pi', 'tool_call'],
    ['prime-agent', 'tool_execution_start']
  ])('leaves %s work running when Escape closes an overlay mid-%s', (agentType, hookEventName) => {
    const server = ingested({
      ...OMP_TOOL,
      source: agentType,
      hookEventName,
      agentType,
      toolName: 'shell'
    })

    vi.setSystemTime(1_200)
    expect(pressKey(server, 'plain-escape')).toBe(false)
    expect(current(server)).toMatchObject({ state: 'working' })
  })

  it('still infers Ctrl+C during an open tool call', () => {
    const server = ingested(CLAUDE_TOOL)

    vi.setSystemTime(1_200)
    expect(pressKey(server, 'ctrl-c')).toBe(true)
    expect(current(server)).toMatchObject({
      state: 'done',
      interrupted: true
    })
  })

  it('keeps a genuine Claude interrupt hook authoritative during an open tool call', () => {
    const server = ingested(CLAUDE_TOOL)
    vi.setSystemTime(1_200)
    expect(pressKey(server, 'plain-escape')).toBe(false)

    vi.setSystemTime(1_400)
    ingest(server, {
      ...CLAUDE_TOOL,
      hookEventName: 'Stop',
      state: 'done',
      toolName: undefined,
      interrupted: true
    })

    expect(current(server)).toMatchObject({
      state: 'done',
      interrupted: true
    })
  })

  it('keeps Claude AskUserQuestion dismissal working while its PreToolUse row waits', () => {
    const server = ingested({
      ...CLAUDE_TOOL,
      state: 'waiting',
      prompt: 'pick a branch name',
      toolName: 'AskUserQuestion'
    })

    vi.setSystemTime(1_200)
    expect(pressKey(server, 'plain-escape')).toBe(true)
    // Why: dismissal restores the lead state the question displaced, so the waiting card clears.
    expect(current(server)).toMatchObject({
      state: 'working'
    })
  })
})

/** The rule has to hold on the path a real agent CLI uses, not only on ingestRemote: the loopback
 *  listener is what a locally launched agent posts to. */
describe('navigation Escape over the loopback hook listener', () => {
  const cases: {
    hookEventName: 'PreToolUse' | 'PostToolUse'
    intent: AgentInterruptInputIntent
    expectedInference: boolean
    expectedState: 'working' | 'done'
  }[] = [
    {
      hookEventName: 'PreToolUse',
      intent: 'plain-escape',
      expectedInference: false,
      expectedState: 'working'
    },
    {
      hookEventName: 'PostToolUse',
      intent: 'plain-escape',
      expectedInference: false,
      expectedState: 'working'
    },
    {
      hookEventName: 'PreToolUse',
      intent: 'ctrl-c',
      expectedInference: true,
      expectedState: 'done'
    }
  ]

  it.each(cases)(
    'a Claude row last seen on $hookEventName answers $intent with $expectedInference',
    async ({ hookEventName, intent, expectedInference, expectedState }) => {
      vi.useRealTimers()
      const server = await startHookServer()
      const post = hookPoster(server)
      await post({ hook_event_name: 'UserPromptSubmit', prompt: 'migrate the schema' })
      await post({
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'pnpm migrate' }
      })
      if (hookEventName === 'PostToolUse') {
        await post({ hook_event_name: 'PostToolUse', tool_name: 'Bash' })
      }

      expect(pressKey(server, intent)).toBe(expectedInference)
      expect(current(server)).toMatchObject({
        state: expectedState,
        ...(expectedInference ? { interrupted: true } : {})
      })
    }
  )
})

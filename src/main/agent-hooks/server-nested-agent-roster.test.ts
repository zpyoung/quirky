import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { PANE } from './server.test-fixtures'
import { postHook, relayStatus } from './hook-status-row-fixture'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../shared/agent-status-types'
import type { AgentHookSource } from '../../shared/agent-hook-relay'
import { buildRuntimeMobileAgentStatus } from '../runtime/runtime-mobile-agent-status-builder'

const CHILD_COUNT = 32

type StatusPayload = {
  state: 'working' | 'done'
  prompt: string
  agentType: string
  model?: string
}

function ingest(server: AgentHookServer, at: number, payload: StatusPayload): void {
  vi.setSystemTime(at)
  relayStatus(server, payload, { hasExplicitPrompt: true })
}

afterEach(() => vi.restoreAllMocks())

describe('nested agent hooks preserve the owning pane', () => {
  let server: AgentHookServer

  const post = (
    source: AgentHookSource,
    payload: Record<string, unknown>,
    overrides: { agentProcess?: string } = {}
  ) => postHook(server, payload, source, overrides)

  beforeEach(async () => {
    server = new AgentHookServer()
    await server.start({ env: 'production' })
  })

  afterEach(() => server.stop())

  it('keeps Claude children, prompt and turn stable through Codex review hooks', async () => {
    const pushed = vi.fn()
    server.setListener(pushed)
    await post('claude', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'claude-parent',
      prompt: 'Fix SSH'
    })
    await post('claude', {
      hook_event_name: 'Stop',
      session_id: 'claude-parent',
      background_tasks: Array.from({ length: CHILD_COUNT }, (_, i) => ({
        id: `child${i}`,
        type: 'subagent',
        status: 'running',
        description: `Fix issue ${i}`
      }))
    })
    const before = server.getStatusSnapshot()
    expect(before[0]).toMatchObject({
      state: 'working',
      prompt: 'Fix SSH',
      mainAgent: { state: 'done' },
      providerSession: { id: 'claude-parent' }
    })
    expect(before[0]?.subagents).toHaveLength(CHILD_COUNT)
    pushed.mockClear()
    for (const hook_event_name of [
      'SessionStart',
      'UserPromptSubmit',
      'PreToolUse',
      'PostToolUse',
      'PermissionRequest',
      'Stop'
    ]) {
      await post('codex', {
        hook_event_name,
        session_id: 'codex-review',
        prompt: 'Review origin/main',
        tool_name: 'shell',
        tool_input: { command: 'git diff' },
        model: 'gpt-6-astra'
      })
      expect(server.getStatusSnapshot()).toEqual(before)
    }
    expect(pushed).not.toHaveBeenCalled()
    await post('claude', {
      hook_event_name: 'PreToolUse',
      session_id: 'claude-parent',
      agent_id: 'child0',
      tool_name: 'Read',
      tool_input: { file_path: 'README.md' }
    })
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      prompt: 'Fix SSH',
      mainAgent: { state: 'done' },
      providerSession: { id: 'claude-parent' },
      subagents: before[0]?.subagents
    })
    await post('claude', {
      hook_event_name: 'SubagentStop',
      session_id: 'claude-parent',
      agent_id: 'child0'
    })
    expect(server.getStatusSnapshot()[0]?.subagents).toHaveLength(CHILD_COUNT - 1)
    await post('claude', {
      hook_event_name: 'Stop',
      session_id: 'claude-parent',
      background_tasks: []
    })
    expect(server.getStatusSnapshot()[0]?.state).toBe('done')
    await post('codex', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'new-codex',
      prompt: 'New turn'
    })
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      prompt: 'New turn',
      providerSession: { id: 'new-codex' }
    })
  })

  it('allows a different provider after the previous status becomes stale', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    await post('claude', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'old-claude',
      prompt: 'Old turn'
    })
    now.mockReturnValue(1_000 + AGENT_STATUS_STALE_AFTER_MS + 1)
    await post('codex', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'new-codex',
      prompt: 'New turn'
    })
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      prompt: 'New turn',
      providerSession: { id: 'new-codex' }
    })
  })

  it('rejects a nested working snapshot from an older relay without renewing the parent', () => {
    const route = { worktreeId: 'folder:workspace' }
    relayStatus(
      server,
      {
        state: 'working',
        prompt: 'Fix SSH',
        agentType: 'claude',
        subagents: [{ id: 'child', state: 'working', startedAt: Date.now() }],
        mainAgent: { state: 'done', stateStartedAt: Date.now() }
      },
      route
    )
    const before = server.getStatusSnapshot()
    const pushed = vi.fn()
    server.setListener(pushed)
    pushed.mockClear()
    relayStatus(
      server,
      {
        state: 'working',
        prompt: 'Review origin/main',
        agentType: 'codex'
      },
      route
    )
    expect(server.getStatusSnapshot()).toEqual(before)
    expect(pushed).not.toHaveBeenCalled()
  })

  it("returns the pane to its owner when the owner's next hook follows a nested agent", async () => {
    const nestedClaude = {
      agentProcess: JSON.stringify({ pid: 4242, platform: 'darwin', startTime: 'nested' })
    }
    await post('codex', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'owner',
      prompt: 'Start job'
    })
    await post('codex', { hook_event_name: 'Stop', session_id: 'owner' })
    await post(
      'claude',
      { hook_event_name: 'UserPromptSubmit', session_id: 'child', prompt: 'Background job' },
      nestedClaude
    )
    expect(server.getStatusSnapshot()[0]).toMatchObject({ agentType: 'claude', state: 'working' })

    await post('codex', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'owner',
      prompt: 'Next task'
    })
    await post(
      'claude',
      { hook_event_name: 'PreToolUse', session_id: 'child', tool_name: 'Bash' },
      nestedClaude
    )

    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      state: 'working',
      prompt: 'Next task',
      providerSession: { id: 'owner' }
    })
  })
})

describe('AgentHookServer nested agent model fence', () => {
  beforeEach(() => {
    _internals.resetCachesForTests()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Why: `claude` running `codex exec` fires codex hooks on the inherited pane key.
  it('keeps the parent model when a nested hook reports its own model', () => {
    const server = new AgentHookServer()
    ingest(server, 1_000, {
      state: 'working',
      prompt: 'parent claude',
      agentType: 'claude',
      model: 'claude-fable-5'
    })
    ingest(server, 1_100, {
      state: 'working',
      prompt: 'nested codex',
      agentType: 'codex',
      model: 'gpt-6-astra'
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, agentType: 'claude', model: 'claude-fable-5' })
    ])
  })

  it('drops the nested model when the fenced parent never reported one', () => {
    const server = new AgentHookServer()
    ingest(server, 1_000, { state: 'working', prompt: 'parent claude', agentType: 'claude' })
    ingest(server, 1_100, {
      state: 'working',
      prompt: 'nested codex',
      agentType: 'codex',
      model: 'gpt-6-astra'
    })

    const [row] = server.getStatusSnapshot()
    expect(row).toMatchObject({ agentType: 'claude' })
    expect(row?.model).toBeUndefined()
  })

  it("keeps a codex parent's model through a nested model-less hook", () => {
    const server = new AgentHookServer()
    ingest(server, 1_000, {
      state: 'working',
      prompt: 'parent codex',
      agentType: 'codex',
      model: 'gpt-6-astra'
    })
    ingest(server, 1_100, { state: 'working', prompt: 'nested claude', agentType: 'claude' })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ agentType: 'codex', model: 'gpt-6-astra' })
    ])
  })

  it('still updates the label on a genuine model switch by the same agent', () => {
    const server = new AgentHookServer()
    ingest(server, 1_000, {
      state: 'working',
      prompt: 'first',
      agentType: 'claude',
      model: 'claude-fable-5'
    })
    ingest(server, 1_100, {
      state: 'working',
      prompt: 'second',
      agentType: 'claude',
      model: 'claude-opus-5-5'
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ agentType: 'claude', model: 'claude-opus-5-5' })
    ])
  })

  it('lets a new agent claim the pane with its model once the parent turn is done', () => {
    const server = new AgentHookServer()
    ingest(server, 1_000, {
      state: 'done',
      prompt: 'parent claude',
      agentType: 'claude',
      model: 'claude-fable-5'
    })
    ingest(server, 1_100, {
      state: 'working',
      prompt: 'codex turn',
      agentType: 'codex',
      model: 'gpt-6-astra'
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ agentType: 'codex', model: 'gpt-6-astra' })
    ])
  })

  // Why: readers retain sparse model labels, so the host must never publish a child's label on the parent.
  it('never pushes a nested codex model to the renderer from real hook bodies', async () => {
    vi.useRealTimers()
    const server = new AgentHookServer()
    await server.start({ env: 'production' })
    const pushed: { agentType?: string; model?: string }[] = []
    server.setListener((event) => pushed.push(event.payload))
    try {
      const steps: [AgentHookSource, Record<string, unknown>][] = [
        ['claude', { hook_event_name: 'UserPromptSubmit', session_id: 'c-1', prompt: 'p' }],
        [
          'codex',
          {
            hook_event_name: 'SessionStart',
            session_id: 'x-1',
            model: 'gpt-6-astra',
            source: 'startup'
          }
        ],
        [
          'codex',
          {
            hook_event_name: 'UserPromptSubmit',
            session_id: 'x-1',
            prompt: 'n',
            model: 'gpt-6-astra'
          }
        ],
        [
          'codex',
          {
            hook_event_name: 'PreToolUse',
            session_id: 'x-1',
            model: 'gpt-6-astra',
            tool_name: 'shell'
          }
        ],
        [
          'codex',
          {
            hook_event_name: 'Stop',
            session_id: 'x-1',
            model: 'gpt-6-astra',
            stop_hook_active: false
          }
        ],
        ['claude', { hook_event_name: 'Stop', session_id: 'c-1' }]
      ]
      for (const [source, body] of steps) {
        await postHook(server, body, source)
      }
      const [row] = server.getStatusSnapshot()
      expect(row).toMatchObject({ agentType: 'claude', state: 'done' })
      expect(row?.model).toBeUndefined()
    } finally {
      server.stop()
    }

    expect(pushed).toHaveLength(2)
    expect(pushed.every((payload) => payload.agentType === 'claude')).toBe(true)
    expect(pushed.map((payload) => payload.model)).not.toContain('gpt-6-astra')
  })
})

describe('nested hooks retain the session used by mobile', () => {
  it('keeps the Claude mobile transcript through a nested Codex review', async () => {
    const server = new AgentHookServer()
    await server.start({ env: 'production' })
    try {
      await postHook(server, {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'claude-parent',
        prompt: 'Review my changes'
      })
      const checkConsumers = () => {
        const mobile = buildRuntimeMobileAgentStatus(
          null,
          {
            type: 'terminal',
            id: 'tab-1::leaf',
            parentTabId: 'tab-1',
            leafId: 'leaf',
            title: 'Claude',
            launchAgent: 'claude',
            isActive: true
          },
          null,
          null,
          () => server.getStatusSnapshot(),
          {
            getPaneKey: () => PANE,
            getLeaf: () => null,
            getTrackedTitle: () => null
          }
        )
        expect(mobile).toMatchObject({
          agentStatus: {
            agentType: 'claude',
            prompt: 'Review my changes',
            providerSession: { id: 'claude-parent' }
          }
        })
      }
      checkConsumers()
      for (const hook_event_name of [
        'SessionStart',
        'UserPromptSubmit',
        'PreToolUse',
        'PostToolUse',
        'PermissionRequest',
        'Stop'
      ]) {
        await postHook(
          server,
          {
            hook_event_name,
            session_id: 'nested-codex',
            prompt: 'Nested review',
            tool_name: 'shell',
            model: 'gpt-6-astra'
          },
          'codex'
        )
        checkConsumers()
      }
    } finally {
      server.stop()
    }
  })
})

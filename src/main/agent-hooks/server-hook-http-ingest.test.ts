import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _internals, type AgentHookServer } from './server'
import { AGENT_STATUS_MAX_FIELD_LENGTH } from '../../shared/agent-status-types'
import type { ClaudeStatusLineRateLimits } from '../../shared/claude-statusline-rate-limits'
import { makePaneKey } from '../../shared/stable-pane-id'
import { PANE, LEAF_2, LEAF_3 } from './server.test-fixtures'
import { disposeHookRig, hookPoster, startHookServer } from './server-hook-rig.test-fixture'

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.restoreAllMocks()
})

function postRaw(
  server: AgentHookServer,
  contentType: string,
  body: string | URLSearchParams,
  headers: Record<string, string> = {},
  path = '/hook/claude'
): Promise<Response> {
  const env = server.buildPtyEnv()
  return fetch(`http://127.0.0.1:${env.QUIRKY_AGENT_HOOK_PORT}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      'X-Quirky-Agent-Hook-Token': env.QUIRKY_AGENT_HOOK_TOKEN,
      ...headers
    },
    body
  })
}

function retryInternals(server: AgentHookServer) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spies on protected AgentHookServer methods that exist on the instance.
  return server as unknown as {
    scheduleAssistantMessageRetry: (...args: unknown[]) => void
    scheduleTranscriptPoll: (...args: unknown[]) => void
  }
}

describe('AgentHookServer hook HTTP ingest', () => {
  it('accepts raw JSON hook bodies with base64 metadata headers', async () => {
    const server = await startHookServer()
    const response = await postRaw(
      server,
      'application/json',
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'raw JSON' }),
      {
        'X-Quirky-Agent-Hook-Meta-Encoding': 'base64',
        'X-Quirky-Agent-Hook-Meta': Buffer.from(
          [PANE, 'tab-1', '', 'wt-1', 'production', ''].join('\x1f')
        ).toString('base64')
      }
    )

    expect(response.status).toBe(204)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        worktreeId: 'wt-1',
        state: 'working',
        prompt: 'raw JSON'
      })
    ])
  })

  it('caches and notifies status/main/plugin before retry scheduling and HTTP response', async () => {
    const server = await startHookServer()
    const order: string[] = []
    const internal = retryInternals(server)
    const originalAssistantRetry = internal.scheduleAssistantMessageRetry.bind(server)
    const originalTranscriptPoll = internal.scheduleTranscriptPoll.bind(server)
    vi.spyOn(internal, 'scheduleAssistantMessageRetry').mockImplementation((...args) => {
      order.push('assistant-retry')
      originalAssistantRetry(...args)
    })
    vi.spyOn(internal, 'scheduleTranscriptPoll').mockImplementation((...args) => {
      order.push('codex-retry')
      originalTranscriptPoll(...args)
    })
    const unsubscribeStatus = server.subscribeStatusChanges(() => order.push('status-change'))
    server.setListener(() => {
      expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
      order.push('main-listener')
    })
    const unsubscribePlugin = server.subscribeEnrichedStatus(() => order.push('plugin-listener'))
    await hookPoster(server)({ hook_event_name: 'UserPromptSubmit', prompt: 'ordered' })
    order.push('response')
    expect(order).toEqual([
      'status-change',
      'main-listener',
      'plugin-listener',
      'assistant-retry',
      'codex-retry',
      'response'
    ])
    unsubscribeStatus()
    unsubscribePlugin()
  })

  it('fails open after a throwing callback with cache retained and retries skipped', async () => {
    const server = await startHookServer()
    const internal = retryInternals(server)
    const assistantRetry = vi.spyOn(internal, 'scheduleAssistantMessageRetry')
    const codexRetry = vi.spyOn(internal, 'scheduleTranscriptPoll')
    server.setListener(() => {
      throw new Error('listener failed')
    })
    await hookPoster(server)({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'cached before callback'
    })
    expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
    expect(assistantRetry).not.toHaveBeenCalled()
    expect(codexRetry).not.toHaveBeenCalled()
  })
  it('ignores local nested Claude Stop while a parent Codex hook status is active', async () => {
    const server = await startHookServer()
    const listener = vi.fn()
    server.setListener(listener)
    const postHook = (source: 'codex' | 'claude', payload: Record<string, unknown>) =>
      hookPoster(server, source)(payload)

    await postHook('codex', {
      hook_event_name: 'UserPromptSubmit',
      prompt: 'parent codex'
    })
    await postHook('claude', {
      hook_event_name: 'Stop',
      last_assistant_message: 'child finished'
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'working',
        prompt: 'parent codex',
        agentType: 'codex'
      })
    ])
    const snapshot = server.getStatusSnapshot()[0]
    expect(snapshot.lastAssistantMessage).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          state: 'working',
          prompt: 'parent codex',
          agentType: 'codex'
        })
      })
    )
  })

  it('does not apply Claude background evidence from a rejected local status', async () => {
    const server = await startHookServer()
    const postClaudeHook = hookPoster(server)

    await postClaudeHook({
      hook_event_name: 'PermissionRequest',
      prompt: 'approve shell',
      tool_name: 'Bash',
      background_tasks: [{ id: 'shell-1', type: 'shell', status: 'running' }],
      session_crons: [{ id: 'cron-1', status: 'running' }]
    })
    const waiting = server.getStatusSnapshot()[0]

    await postClaudeHook({
      hook_event_name: 'PreToolUse',
      prompt: 'approve shell',
      tool_name: 'OtherTool',
      background_tasks: [],
      session_crons: []
    })

    expect(server.getStatusSnapshot()[0]).toEqual(waiting)
    expect(server._getStateForTests().claudeRunningNonAgentTaskPaneKeys.has(PANE)).toBe(true)
    expect(server._getStateForTests().claudeActiveSessionCronPaneKeys.has(PANE)).toBe(true)
  })

  it('maps registered legacy numeric HTTP pane keys to stable pane keys', async () => {
    const server = await startHookServer()
    server.registerPaneKeyAlias('tab-1:0', PANE)
    await hookPoster(server)(
      { hook_event_name: 'UserPromptSubmit', prompt: 'legacy pane' },
      { paneKey: 'tab-1:0' }
    )

    const listener = vi.fn()
    server.setListener(listener)

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        payload: expect.objectContaining({
          state: 'working',
          prompt: 'legacy pane',
          agentType: 'claude'
        })
      })
    )
  })

  it('tracks hook posts with an empty paneKey before dropping them', async () => {
    const server = await startHookServer()
    await hookPoster(server)(
      {
        hook_event_name: 'UserPromptSubmit',
        prompt: 'missing pane'
      },
      { paneKey: '' }
    )
    const listener = vi.fn()
    server.setListener(listener)

    expect(listener).not.toHaveBeenCalled()
  })

  // Why (agent-status-over-SSH §3): ingestRemote must run the same warn-once diagnostics as the local HTTP path so stale remote hooks signal locally.
  it('runs warn-once env/version diagnostics on relay-forwarded events', async () => {
    const server = await startHookServer()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const listener = vi.fn()
    server.setListener(listener)

    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        env: 'development',
        version: '999',
        payload: {
          state: 'working',
          paneKey: PANE,
          updatedAt: Date.now(),
          agentType: 'claude'
        }
      },
      'conn-1'
    )

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        connectionId: 'conn-1',
        payload: expect.objectContaining({ state: 'working', agentType: 'claude' })
      })
    )

    const warnCalls = warn.mock.calls.map((c) => String(c[0]))
    expect(warnCalls.some((m) => m.includes('v999'))).toBe(true)
    expect(warnCalls.some((m) => m.includes('development') && m.includes('production'))).toBe(true)

    const warnsAfterFirst = warn.mock.calls.length
    const secondPane = makePaneKey('tab-2', LEAF_2)
    server.ingestRemote(
      {
        paneKey: secondPane,
        env: 'development',
        version: '999',
        payload: {
          state: 'working',
          paneKey: secondPane,
          updatedAt: Date.now(),
          agentType: 'claude'
        }
      },
      'conn-1'
    )
    expect(warn.mock.calls.length).toBe(warnsAfterFirst)
    // Why: assert fanout still fires on the second event too, else a refactor that drops it would pass on warn-count alone.
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('treats remote env as normal relay traffic and normalizes payload at the trust boundary', async () => {
    const server = await startHookServer()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const listener = vi.fn()
    server.setListener(listener)

    const oversizedPrompt = 'x'.repeat(AGENT_STATUS_MAX_FIELD_LENGTH + 50)
    const remotePane = makePaneKey('tab-3', LEAF_3)
    server.ingestRemote(
      {
        paneKey: ` ${remotePane} `,
        tabId: ' tab-3 ',
        worktreeId: ' wt-3 ',
        env: 'remote',
        version: '1',
        payload: {
          state: 'done',
          prompt: oversizedPrompt,
          agentType: 'codex'
        }
      },
      ' conn-9 '
    )

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: remotePane,
        tabId: 'tab-3',
        worktreeId: 'wt-3',
        connectionId: 'conn-9',
        payload: expect.objectContaining({
          state: 'done',
          agentType: 'codex',
          prompt: 'x'.repeat(AGENT_STATUS_MAX_FIELD_LENGTH)
        })
      })
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('accepts form-encoded hook posts from Unix managed scripts', async () => {
    const server = await startHookServer()
    const env = server.buildPtyEnv()
    const params = new URLSearchParams({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'repo::/tmp/worktree with "quotes"',
      env: 'production',
      version: env.QUIRKY_AGENT_HOOK_VERSION ?? '',
      payload: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'form encoded'
      })
    })

    const response = await postRaw(server, 'application/x-www-form-urlencoded', params)
    expect(response.status).toBe(204)

    const listener = vi.fn()
    server.setListener(listener)

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'repo::/tmp/worktree with "quotes"',
        connectionId: null,
        receivedAt: expect.any(Number),
        stateStartedAt: expect.any(Number),
        payload: expect.objectContaining({
          state: 'working',
          prompt: 'form encoded',
          agentType: 'claude'
        })
      })
    )
  })
})

describe('AgentHookServer /statusline/claude', () => {
  // Why: locks the /statusline/claude loopback contract — form-encoded posts from the
  // managed statusline script must reach the listener, and junk must fail open (204).
  async function statusLinePane() {
    const server = await startHookServer()
    const events: ClaudeStatusLineRateLimits[] = []
    server.setClaudeStatusLineListener((event) => {
      events.push(event)
    })
    const post = (body: string, token?: string) =>
      postRaw(
        server,
        'application/x-www-form-urlencoded',
        body,
        token ? { 'X-Quirky-Agent-Hook-Token': token } : {},
        '/statusline/claude'
      )
    return { post, events }
  }

  it('forwards parsed rate limits to the statusline listener', async () => {
    const { post, events } = await statusLinePane()

    const payload = JSON.stringify({
      rate_limits: {
        five_hour: { used_percentage: 12.5, resets_at: 1738425600 },
        seven_day: { used_percentage: 40, resets_at: 1712059200 }
      }
    })
    const body = new URLSearchParams({
      paneKey: 'pane-1',
      configDir: '/home/dev/managed',
      payload
    }).toString()

    await expect(post(body)).resolves.toMatchObject({ status: 204 })
    expect(events).toEqual([
      {
        configDir: '/home/dev/managed',
        fiveHour: { used_percentage: 12.5, resets_at: 1738425600 },
        sevenDay: { used_percentage: 40, resets_at: 1712059200 }
      }
    ])
  })

  it('rejects posts with a bad token and ignores payloads without rate limits', async () => {
    const { post, events } = await statusLinePane()

    await expect(post('payload={}', 'wrong-token')).resolves.toMatchObject({ status: 403 })

    const noLimits = new URLSearchParams({
      paneKey: 'pane-1',
      payload: JSON.stringify({ context_window: { used_percentage: 8 } })
    }).toString()
    await expect(post(noLimits)).resolves.toMatchObject({ status: 204 })

    await expect(post('payload=not-json')).resolves.toMatchObject({ status: 204 })

    expect(events).toEqual([])
  })
})

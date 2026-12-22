import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentHookServer } from './server'
import {
  bindOpenCodeSession,
  lookupOpenCodePaneLaunchToken,
  lookupOpenCodeSessionPane
} from '../../shared/agent-hook-listener/opencode-session-registry'
import { makePaneKey } from '../../shared/stable-pane-id'

const PANE = makePaneKey('tab-opencode', '11111111-1111-4111-8111-111111111111')
const TARGET_PANE = makePaneKey('tab-opencode', '22222222-2222-4222-8222-222222222222')

function postOpenCode(
  server: AgentHookServer,
  body: Record<string, unknown>,
  source: 'opencode' | 'mimo-code' = 'opencode',
  token = server.buildPtyEnv().QUIRKY_AGENT_HOOK_TOKEN
): Promise<Response> {
  const { QUIRKY_AGENT_HOOK_PORT } = server.buildPtyEnv()
  return fetch(`http://127.0.0.1:${QUIRKY_AGENT_HOOK_PORT}/hook/${source}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Quirky-Agent-Hook-Token': token },
    body: JSON.stringify(body)
  })
}

describe('AgentHookServer OpenCode lifecycle', () => {
  const servers: AgentHookServer[] = []

  afterEach(() => {
    for (const server of servers) {
      server.stop()
    }
    servers.length = 0
  })

  async function setup(): Promise<{
    server: AgentHookServer
    post: (
      payload: Record<string, unknown>,
      launchToken: string,
      paneKey?: string,
      source?: 'opencode' | 'mimo-code'
    ) => Promise<Response>
  }> {
    const server = new AgentHookServer()
    servers.push(server)
    await server.start({ env: 'production' })
    return {
      server,
      post: (payload, launchToken, paneKey = PANE, source = 'opencode') =>
        postOpenCode(
          server,
          {
            paneKey,
            launchToken,
            tabId: 'tab-opencode',
            worktreeId: 'wt-opencode',
            env: 'production',
            payload
          },
          source
        )
    }
  }

  it('accepts Busy after a retired pane receives a root SessionStart', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)

    await post({ hook_event_name: 'SessionStart', sessionID: 'fresh' }, 'fresh-token')
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'done',
        sessionBoundary: true,
        providerSession: { key: 'session_id', id: 'fresh' }
      })
    ])

    await post({ hook_event_name: 'SessionBusy', sessionID: 'fresh' }, 'fresh-token')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, state: 'working', agentType: 'opencode' })
    ])
  })

  it('accepts a resumed fresh user MessagePart but not arbitrary Busy', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)

    await post({ hook_event_name: 'SessionBusy', sessionID: 'resumed' }, 'resume-token')
    expect(server.getStatusSnapshot()).toEqual([])

    await post(
      {
        hook_event_name: 'MessagePart',
        role: 'user',
        text: 'continue the task',
        messageID: 'message-resumed',
        sessionID: 'resumed'
      },
      'resume-token'
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: 'continue the task' })
    ])
  })

  it('maps question.asked attention to Waiting after restart', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)
    await post({ hook_event_name: 'SessionStart', sessionID: 'fresh' }, 'fresh-token')

    await post(
      { hook_event_name: 'AskUserQuestion', id: 'question-1', sessionID: 'fresh' },
      'fresh-token'
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'waiting', agentType: 'opencode' })
    ])
  })

  it('suppresses stale old-token Busy after a fresh restart', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)
    await post({ hook_event_name: 'SessionStart', sessionID: 'fresh' }, 'fresh-token')
    await post({ hook_event_name: 'SessionBusy', sessionID: 'fresh' }, 'fresh-token')

    await post(
      { hook_event_name: 'SessionBusy', sessionID: 'old', prompt: 'stale prompt' },
      'old-token'
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: '' })
    ])
  })

  it('clears the destination token fence when pane authority transfers', async () => {
    const { server, post } = await setup()
    await post(
      { hook_event_name: 'SessionBusy', sessionID: 'target-old' },
      'target-old-token',
      TARGET_PANE
    )
    server.retirePaneAuthority(TARGET_PANE)
    await post(
      { hook_event_name: 'SessionStart', sessionID: 'target-fresh' },
      'target-fresh-token',
      TARGET_PANE
    )
    await post({ hook_event_name: 'SessionBusy', sessionID: 'source' }, 'source-token')

    // The destination fence rejects the source token until the transfer removes it.
    await post(
      { hook_event_name: 'SessionBusy', sessionID: 'source-before-transfer' },
      'source-token',
      TARGET_PANE
    )
    expect(
      server.getStatusSnapshot().find((entry) => entry.paneKey === TARGET_PANE)?.providerSession
    ).toEqual({ key: 'session_id', id: 'target-fresh' })

    server.transferPaneAuthority(PANE, TARGET_PANE, 'pty-opencode')
    await post(
      { hook_event_name: 'SessionBusy', sessionID: 'source-after-transfer' },
      'source-token',
      TARGET_PANE
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: TARGET_PANE,
        providerSession: { key: 'session_id', id: 'source-after-transfer' }
      })
    ])
  })

  it('re-fences on a new SessionStart while the pane stays authorized', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)
    await post({ hook_event_name: 'SessionStart', sessionID: 'restart' }, 'restart-token')
    await post({ hook_event_name: 'SessionBusy', sessionID: 'restart' }, 'restart-token')
    // The stale old-token follow-up stays fenced out.
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ providerSession: { key: 'session_id', id: 'restart' } })
    ])

    // Why: the runtime defers retirement while an agent stays in the foreground, so a
    // genuinely new process can start in a still-authorized pane. Its SessionStart must
    // replace the stale fence — not be swallowed as a stale event (rowless reuse).
    await post({ hook_event_name: 'SessionStart', sessionID: 'fresh' }, 'fresh-token')
    await post({ hook_event_name: 'SessionBusy', sessionID: 'fresh' }, 'fresh-token')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ providerSession: { key: 'session_id', id: 'fresh' } })
    ])
  })

  it('keeps the fence when a live pane sees a tokenless SessionStart', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)
    await post({ hook_event_name: 'SessionStart', sessionID: 'restart' }, 'restart-token')
    await post({ hook_event_name: 'SessionBusy', sessionID: 'restart' }, 'restart-token')

    // Why: an untokened boundary cannot prove which process it belongs to, so dropping
    // the fence for it would reopen the pane to every stale token.
    await post({ hook_event_name: 'SessionStart', sessionID: 'tokenless' }, '')
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ providerSession: { key: 'session_id', id: 'restart' } })
    ])
  })

  it('does not let a stale explicit prompt re-fence a live pane', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')
    server.retirePaneAuthority(PANE)
    await post({ hook_event_name: 'SessionStart', sessionID: 'restart' }, 'restart-token')
    await post({ hook_event_name: 'SessionBusy', sessionID: 'restart' }, 'restart-token')

    // Why: prompts recur mid-session, so honoring one as a process boundary would hand
    // the pane back to any still-live stale process.
    await post(
      {
        hook_event_name: 'MessagePart',
        role: 'user',
        text: 'stale prompt',
        messageID: 'message-stale',
        sessionID: 'old'
      },
      'old-token'
    )
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ providerSession: { key: 'session_id', id: 'restart' }, prompt: '' })
    ])
  })

  it('restarts a retired mimo-code pane on an explicit user prompt', async () => {
    const { server, post } = await setup()
    await post({ hook_event_name: 'SessionBusy', sessionID: 'old' }, 'old-token', PANE, 'mimo-code')
    server.retirePaneAuthority(PANE)

    // Why: mimo-code emits no SessionStart, so the explicit prompt is its only restart
    // boundary — excluding it would strand every retired mimo-code pane.
    await post(
      {
        hook_event_name: 'MessagePart',
        role: 'user',
        text: 'continue the task',
        messageID: 'message-resumed',
        sessionID: 'resumed'
      },
      'resume-token',
      PANE,
      'mimo-code'
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt: 'continue the task' })
    ])
  })
})

const PANE_A = makePaneKey('tab-a', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
const PANE_B = makePaneKey('tab-b', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
const PANE_C = makePaneKey('tab-c', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')

class IsolatedHookServer extends AgentHookServer {
  isolateBinder(dbPath: string) {
    this._setOpenCodeBinderDepsForTests({
      dbPath: () => dbPath,
      listPanes: () => [],
      sweep: async () => []
    })
  }
}

describe('legacy TUI identity admitted by the canonical hook server', () => {
  let dir: string
  let server: IsolatedHookServer

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'quirky-opencode-tui-host-'))
    server = new IsolatedHookServer()
    server.isolateBinder(join(dir, 'no-user-database'))
    await server.start({ env: 'test', userDataPath: dir })
  })
  afterEach(() => {
    server.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  async function post(
    paneKey: string,
    sessionID: string,
    hookEventName = 'SessionBusy',
    extra: Record<string, unknown> = {}
  ) {
    const response = await postOpenCode(server, {
      paneKey,
      tabId: paneKey.split(':')[0],
      worktreeId: 'folder::same-folder',
      env: 'test',
      launchToken: 'old-generation',
      opencodeTui: 1,
      payload: { hook_event_name: hookEventName, sessionID },
      ...extra
    })
    expect(response.ok).toBe(true)
  }
  const binding = (id: string) => lookupOpenCodeSessionPane(server._getStateForTests(), id)

  it('publishes two same-folder sessions separately and prevents a shared post from ending either', async () => {
    await post(PANE_A, 'ses_a')
    await post(PANE_B, 'ses_b')
    await post(PANE_A, 'ses_b', 'SessionIdle', { opencodeTui: undefined, opencodeSharedServer: 1 })
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE_A, state: 'working' }),
      expect.objectContaining({ paneKey: PANE_B, state: 'working' })
    ])
    await post(PANE_B, 'ses_b', 'SessionIdle')
    expect(server.getStatusSnapshotForPane(PANE_A)[0]?.state).toBe('working')
    expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('done')
    expect(binding('ses_a')?.paneKey).toBe(PANE_A)
    expect(binding('ses_b')?.paneKey).toBe(PANE_B)
  })

  it('keeps the known creator when a different live pane views its session', async () => {
    await post(PANE_B, 'ses_b')
    await post(PANE_A, 'ses_b')
    expect(binding('ses_b')?.paneKey).toBe(PANE_B)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE_B, state: 'working' })
    ])
  })

  describe.each(['retired', 'closed-tab', 'replaced-token'] as const)(
    '%s physical viewer',
    (fence) => {
      it.each(['SessionIdle', 'PermissionRequest', 'MessagePart'] as const)(
        'cannot overwrite its live creator with a late %s',
        async (hookEventName) => {
          await post(PANE_B, 'ses_b', 'SessionBusy', { launchToken: 'creator-live' })
          await post(PANE_C, 'ses_c', 'SessionBusy', { launchToken: 'viewer-old' })
          if (fence === 'closed-tab') {
            server.dropStatusEntriesByTabPrefix('tab-c')
          } else {
            server.retirePaneAuthority(PANE_C)
            if (fence === 'replaced-token') {
              await post(PANE_C, 'ses_new', 'SessionStart', { launchToken: 'viewer-new' })
            }
          }
          const state = server._getStateForTests()
          const creator = state.lastStatusByPaneKey.get(PANE_B)
          const owner = { ...binding('ses_b') }
          const tokens = [...state.lastLaunchTokenByPaneKey]
          await post(PANE_C, 'ses_b', hookEventName, {
            launchToken: 'viewer-old',
            payload: {
              hook_event_name: hookEventName,
              sessionID: 'ses_b',
              role: 'assistant',
              text: 'late viewer text',
              permission: 'bash',
              requestID: 'late-request'
            }
          })
          expect(state.lastStatusByPaneKey.get(PANE_B)).toBe(creator)
          expect(binding('ses_b')).toEqual(owner)
          expect([...state.lastLaunchTokenByPaneKey]).toEqual(tokens)
          expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('working')
        }
      )
    }
  )

  it('does not let a rejected same-pane token replace the creator token used by a live viewer', async () => {
    server.retirePaneAuthority(PANE_B)
    await post(PANE_B, 'ses_b', 'SessionStart', { launchToken: 'creator-live' })
    await post(PANE_B, 'ses_b', 'SessionBusy', { launchToken: 'creator-live' })
    await post(PANE_B, 'ses_b', 'SessionIdle', { launchToken: 'creator-old' })
    expect(lookupOpenCodePaneLaunchToken(server._getStateForTests(), PANE_B)).toBe('creator-live')
    await post(PANE_C, 'ses_b', 'SessionIdle', { launchToken: 'viewer-live' })
    expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('done')
    expect(binding('ses_b')?.paneKey).toBe(PANE_B)
  })

  it('admits a replacement viewer with its own current token and keeps the creator', async () => {
    await post(PANE_B, 'ses_b', 'SessionBusy', { launchToken: 'creator-live' })
    await post(PANE_C, 'ses_c', 'SessionBusy', { launchToken: 'viewer-old' })
    server.retirePaneAuthority(PANE_C)
    await post(PANE_C, 'ses_new', 'SessionStart', { launchToken: 'viewer-new' })
    await post(PANE_C, 'ses_b', 'SessionIdle', { launchToken: 'viewer-new' })
    expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('done')
    expect(binding('ses_b')?.paneKey).toBe(PANE_B)
    await post(PANE_C, 'ses_new', 'SessionBusy', { launchToken: 'viewer-new' })
    expect(server.getStatusSnapshotForPane(PANE_C)[0]?.state).toBe('working')
  })

  it('allows a fresh viewer user prompt to restart its physical pane and fence later hooks', async () => {
    await post(PANE_B, 'ses_b', 'SessionBusy', { launchToken: 'creator-live' })
    await post(PANE_C, 'ses_c', 'SessionBusy', { launchToken: 'viewer-old' })
    server.retirePaneAuthority(PANE_C)
    await post(PANE_C, 'ses_b', 'MessagePart', {
      launchToken: 'viewer-new',
      payload: {
        hook_event_name: 'MessagePart',
        sessionID: 'ses_b',
        role: 'user',
        text: 'continue from this live viewer'
      }
    })
    const creator = server._getStateForTests().lastStatusByPaneKey.get(PANE_B)
    expect(creator?.payload.prompt).toBe('continue from this live viewer')
    await post(PANE_C, 'ses_b', 'SessionIdle', { launchToken: 'viewer-old' })
    expect(server._getStateForTests().lastStatusByPaneKey.get(PANE_B)).toBe(creator)
    await post(PANE_C, 'ses_b', 'SessionIdle', { launchToken: 'viewer-new' })
    expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('done')
    expect(binding('ses_b')?.paneKey).toBe(PANE_B)
  })

  it('applies the physical launch fence through an existing legacy pane alias', async () => {
    await post(PANE_B, 'ses_b', 'SessionBusy', { launchToken: 'creator-live' })
    await post(PANE_C, 'ses_c', 'SessionBusy', { launchToken: 'viewer-old' })
    server.retirePaneAuthority(PANE_C)
    await post(PANE_C, 'ses_new', 'SessionStart', { launchToken: 'viewer-new' })
    server.registerPaneKeyAlias('tab-c:0', PANE_C, 'pty-c')
    const creator = server._getStateForTests().lastStatusByPaneKey.get(PANE_B)
    await post('tab-c:0', 'ses_b', 'SessionIdle', { launchToken: 'viewer-old' })
    expect(server._getStateForTests().lastStatusByPaneKey.get(PANE_B)).toBe(creator)
    await post('tab-c:0', 'ses_b', 'SessionIdle', { launchToken: 'viewer-new' })
    expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('done')
  })

  it('preserves attribution from an old frozen server stamp even when its physical tab closed', async () => {
    await post(PANE_B, 'ses_b', 'SessionBusy', { opencodeTui: undefined })
    bindOpenCodeSession(server._getStateForTests(), 'ses_b', {
      paneKey: PANE_B,
      boundAt: 1,
      basis: 'argv'
    })
    server.dropStatusEntriesByTabPrefix('tab-c')
    await post(PANE_C, 'ses_b', 'SessionIdle', { opencodeTui: undefined })
    expect(server.getStatusSnapshotForPane(PANE_B)[0]?.state).toBe('done')
  })

  it('retains the creator destination fence after admitting a live viewer', async () => {
    await post(PANE_B, 'ses_b')
    server.dropStatusEntriesByTabPrefix('tab-b')
    bindOpenCodeSession(server._getStateForTests(), 'ses_b', {
      paneKey: PANE_B,
      boundAt: 1,
      basis: 'argv'
    })
    await post(PANE_C, 'ses_b', 'SessionIdle')
    expect(server.getStatusSnapshot()).toEqual([])
    expect(binding('ses_b')?.basis).toBe('argv')
  })

  it('does not resurrect retired identity from a late old-generation hook', async () => {
    await post(PANE_A, 'ses_old')
    server.retirePaneAuthority(PANE_A)
    expect(binding('ses_old')).toBeUndefined()
    await post(PANE_A, 'ses_old', 'SessionIdle')
    expect(binding('ses_old')).toBeUndefined()
    expect(server.getStatusSnapshot()).toEqual([])
    await post(PANE_A, 'ses_new', 'SessionStart', { launchToken: 'new-generation' })
    expect(binding('ses_new')?.paneKey).toBe(PANE_A)
    expect(binding('ses_old')).toBeUndefined()
  })

  it('rejects another execution host token before learning its identity', async () => {
    const other = new IsolatedHookServer()
    other.isolateBinder(join(dir, 'other-no-user-database'))
    await other.start({ env: 'other-host', userDataPath: join(dir, 'other-host') })
    try {
      const response = await postOpenCode(
        server,
        {
          paneKey: PANE_A,
          env: 'other-host',
          opencodeTui: 1,
          payload: { hook_event_name: 'SessionBusy', sessionID: 'ses_other_host' }
        },
        'opencode',
        other.buildPtyEnv().QUIRKY_AGENT_HOOK_TOKEN
      )
      expect(response.status).toBe(403)
      expect(binding('ses_other_host')).toBeUndefined()
      expect(server.getStatusSnapshot()).toEqual([])
    } finally {
      other.stop()
    }
  })
})

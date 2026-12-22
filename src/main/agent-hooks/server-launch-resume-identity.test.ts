import { afterEach, describe, expect, it, vi } from 'vitest'
import { PANE } from './server.test-fixtures'
import { restartableHookServers } from './hook-server-restart-fixture'
import { postHook } from './hook-status-row-fixture'

const RESUMED = { key: 'session_id' as const, id: 'resumed-session' }

// #10923: Codex runs SessionStart only at its first turn, so a resumed pane is silent until the
// user types; the host that launched the resume seeds the identity every reader joins on.
describe('a resume launch seeds the pane identity', () => {
  const hooks = restartableHookServers('quirky-launch-resume-identity-')

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('publishes an identity-only row before the agent reports', async () => {
    const server = await hooks.start()
    server.recordLaunchResumeIdentity({
      paneKey: PANE,
      worktreeId: 'wt-1',
      agentType: 'codex',
      providerSession: RESUMED,
      launchedAt: Date.now()
    })
    expect(server.getStatusSnapshotForPane(PANE)).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        agentType: 'codex',
        providerSession: RESUMED,
        providerSessionOnly: true
      })
    ])
  })

  it("yields to the agent's own report and is replaced by its first hook", async () => {
    const server = await hooks.start()
    const launchedAt = Date.now() - 1_000
    await postHook(
      server,
      { hook_event_name: 'SessionStart', session_id: 'agent-reported' },
      'codex'
    )
    server.recordLaunchResumeIdentity({
      paneKey: PANE,
      agentType: 'codex',
      providerSession: RESUMED,
      launchedAt
    })
    expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id).toBe('agent-reported')
  })

  it("replaces a row left by the pane's previous process", async () => {
    const server = await hooks.start()
    await postHook(server, { hook_event_name: 'Stop', session_id: 'previous-run' }, 'codex')
    server.recordLaunchResumeIdentity({
      paneKey: PANE,
      agentType: 'codex',
      providerSession: RESUMED,
      launchedAt: Date.now() + 1_000
    })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      providerSession: RESUMED,
      providerSessionOnly: true
    })

    await postHook(
      server,
      { hook_event_name: 'UserPromptSubmit', session_id: RESUMED.id, prompt: 'go on' },
      'codex'
    )
    const [row] = server.getStatusSnapshotForPane(PANE)
    expect(row?.providerSessionOnly).toBeUndefined()
    expect(row).toMatchObject({ state: 'working', providerSession: RESUMED })
  })

  it('keeps the seeded identity when terminal evidence starts the first turn', async () => {
    const server = await hooks.start()
    server.recordLaunchResumeIdentity({
      paneKey: PANE,
      agentType: 'opencode2',
      providerSession: RESUMED,
      launchedAt: Date.now()
    })
    server.ingestTerminalStatus({
      paneKey: PANE,
      origin: 'process',
      payload: { state: 'working', prompt: '', agentType: 'opencode2' }
    })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      providerSession: RESUMED
    })
  })

  it('keeps the seeded identity across a host restart', async () => {
    const server = await hooks.start()
    server.recordLaunchResumeIdentity({
      paneKey: PANE,
      worktreeId: 'wt-1',
      agentType: 'codex',
      providerSession: RESUMED,
      launchedAt: Date.now()
    })
    // Synchronous flush via stop() captures the trailing-debounced write.
    server.stop()
    const restarted = await hooks.start()
    expect(restarted.getStatusSnapshotForPane(PANE)).toEqual([
      expect.objectContaining({
        agentType: 'codex',
        providerSession: RESUMED,
        providerSessionOnly: true
      })
    ])
  })

  it('ignores a pane key that is not a stable tab:leaf key', async () => {
    const server = await hooks.start()
    server.recordLaunchResumeIdentity({
      paneKey: 'not-a-pane',
      agentType: 'codex',
      providerSession: RESUMED,
      launchedAt: Date.now()
    })
    expect(server.getStatusSnapshot()).toEqual([])
  })
})

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookServer } from './server'
import { recentTs, PANE, RUNNING_SHELL } from './server.test-fixtures'
import { restartableHookServers } from './hook-server-restart-fixture'
import { postHook } from './hook-status-row-fixture'

afterEach(() => {
  vi.restoreAllMocks()
})

const hooks = restartableHookServers('quirky-laststatus-')

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const codexWorker = (prompt: string) => ({ state: 'working', prompt, agentType: 'codex' })

function writeSshOrLocalEntry(entry: Record<string, unknown>): void {
  const receivedAt = recentTs()
  hooks.writeLastStatus({
    [PANE]: {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      receivedAt,
      stateStartedAt: receivedAt,
      ...entry
    }
  })
}

describe('writing last-status.json', () => {
  it('writes last-status.json after a hook event', async () => {
    const launchToken = 'launch-bearer-must-not-persist'
    const server = await hooks.start()
    await postHook(
      server,
      { hook_event_name: 'UserPromptSubmit', prompt: 'persist me' },
      'claude',
      { launchToken }
    )
    await postHook(
      server,
      { hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] },
      'claude',
      { launchToken }
    )
    // Synchronous flush via stop() captures the trailing-debounced write.
    server.flushStatusPersistSync()
    expect(existsSync(hooks.lastStatusPath())).toBe(true)
    const file = hooks.readLastStatus()
    expect(file.version).toBe(2)
    expect(file.entries[PANE]).toMatchObject({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      receivedAt: expect.any(Number),
      stateStartedAt: expect.any(Number),
      payload: expect.objectContaining({
        state: 'working',
        workingMode: 'monitoring',
        prompt: 'persist me'
      })
    })
    expect(file.entries[PANE].launchToken).toBeUndefined()
    expect(file.entries[PANE].launchTokenHash).toBe(sha256(launchToken))
    // The shell fact is persisted: hydration reads it to decide whether a settled main agent held
    // open by children may be seeded, which `mainAgent` alone cannot say (see server-types.ts).
    expect(file.entries[PANE].claudeRunningNonAgentTask).toBe(true)
    expect(file.entries[PANE].payload.mainAgent).toEqual({
      state: 'done',
      stateStartedAt: expect.any(Number)
    })
    expect(hooks.readLastStatusText()).not.toContain(launchToken)
  })

  it('scrubs a legacy persisted launch bearer while retaining its authority commitment', async () => {
    const launchToken = 'legacy-launch-bearer'
    const launchTokenHash = sha256(launchToken)
    writeSshOrLocalEntry({
      launchToken,
      connectionId: null,
      payload: codexWorker('legacy worker')
    })
    const expectScrubbed = (server: AgentHookServer): void => {
      expect(server.getHydratedAuthorityCommitments()).toEqual([
        expect.objectContaining({ paneKey: PANE, launchTokenHash })
      ])
      expect(server.getStatusSnapshotForPane(PANE)[0]?.launchToken).toBeUndefined()
    }

    const server = await hooks.start()
    expectScrubbed(server)
    const persisted = hooks.readLastStatusText()
    expect(persisted).not.toContain(launchToken)
    expect(JSON.parse(persisted).entries[PANE]).toMatchObject({ launchTokenHash })
    server.stop()

    expectScrubbed(await hooks.start())
  })

  it('persists SSH authority through transient clears until explicit retirement', async () => {
    const launchTokenHash = sha256('retained-ssh-launch-bearer')
    writeSshOrLocalEntry({
      launchTokenHash,
      connectionId: 'ssh-target',
      payload: codexWorker('retained SSH worker')
    })
    const attest = (server: AgentHookServer) =>
      server.attestCompatibilityAuthority({
        paneKey: PANE,
        launchTokenHash,
        connectionId: 'ssh-target',
        terminalProvenance: 'restored'
      })

    const first = await hooks.start()
    first.clearStatusEntriesForConnection('ssh-target')
    first.flushStatusPersistSync()
    first.stop()

    const afterClear = hooks.readLastStatus()
    expect(afterClear.entries).toEqual({})
    expect(afterClear.authorityCommitments[PANE]).toMatchObject({
      paneKey: PANE,
      launchTokenHash,
      connectionId: 'ssh-target'
    })

    const restored = await hooks.start()
    expect(attest(restored)).toEqual({ paneKey: PANE, source: 'hydrated_commitment' })
    restored.retirePaneAuthority(PANE)

    const retired = await hooks.restart(restored)
    expect(attest(retired)).toBeNull()
  })

  it('persists and hydrates Pi session identity without creating status telemetry', async () => {
    const firstServer = await hooks.start()
    const firstRendererListener = vi.fn()
    const statusChangeListener = vi.fn()
    firstServer.setListener(firstRendererListener)
    firstServer.subscribeStatusChanges(statusChangeListener)
    const providerSession = {
      key: 'session_id',
      id: 'pi-session-1',
      transcriptPath: '/tmp/pi-session-1.jsonl'
    }
    await postHook(
      firstServer,
      {
        hook_event_name: 'session_start',
        session_id: 'pi-session-1',
        session_file: '/tmp/pi-session-1.jsonl'
      },
      'pi'
    )
    expect(firstRendererListener).toHaveBeenCalledWith(
      expect.objectContaining({ paneKey: PANE, providerSessionOnly: true, providerSession })
    )
    expect(statusChangeListener).toHaveBeenCalledWith([])

    firstServer.flushStatusPersistSync()
    expect(hooks.readLastStatus().entries[PANE]).toMatchObject({
      providerSessionOnly: true,
      providerSession
    })
    firstServer.stop()

    const hydratedServer = await hooks.start()
    const hydratedListener = vi.fn()
    hydratedServer.setListener(hydratedListener)
    expect(hydratedListener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        providerSessionOnly: true,
        providerSession: expect.objectContaining({ transcriptPath: '/tmp/pi-session-1.jsonl' }),
        isReplay: true
      })
    )
    expect(hydratedServer.getStatusChangeSnapshot()).toEqual([])
  })

  it('does not write prompt interaction keys to last-status.json', async () => {
    const server = await hooks.start()
    await postHook(
      server,
      {
        hook_event_name: 'MessagePart',
        role: 'user',
        text: 'persist status only',
        messageID: 'opencode-local-message-id'
      },
      'opencode'
    )
    server.flushStatusPersistSync()
    const file = hooks.readLastStatus()
    expect(file.entries[PANE].payload.prompt).toBe('persist status only')
    expect(file.entries[PANE].promptInteractionKey).toBeUndefined()
  })
})

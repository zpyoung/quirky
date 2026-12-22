import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { seedLegacyAgentStatusForTests } from '../../shared/agent-hook-listener/listener-state'
import { makePaneKey } from '../../shared/stable-pane-id'
import { AgentHookServer } from './server'

const PANE_KEY = makePaneKey('tab-authority', '11111111-1111-4111-8111-111111111111')
const SECOND_PANE_KEY = makePaneKey('tab-authority-2', '22222222-2222-4222-8222-222222222222')

function seedPreRestartRow(server: AgentHookServer): void {
  const hydrated = {
    paneKey: PANE_KEY,
    launchToken: 'launch-before-restart',
    tabId: 'tab-authority',
    worktreeId: 'repo::before',
    connectionId: 'ssh-target',
    payload: { state: 'working', prompt: 'before', agentType: 'codex' },
    receivedAt: 100,
    stateStartedAt: 100
  } satisfies AgentHookEventPayload & { receivedAt: number; stateStartedAt: number }
  seedLegacyAgentStatusForTests(server._getStateForTests(), hydrated)
}

function report(server: AgentHookServer, launchToken: string, worktree: string): void {
  server.ingestRemote(
    {
      paneKey: PANE_KEY,
      launchToken,
      tabId: 'tab-authority',
      worktreeId: `repo::${worktree}`,
      payload: { state: 'working', prompt: worktree, agentType: 'codex' }
    },
    'ssh-target'
  )
}

function attest(
  server: AgentHookServer,
  launchToken: string,
  terminalProvenance: 'current_runtime' | 'restored'
) {
  return server.attestCompatibilityAuthority({
    paneKey: PANE_KEY,
    launchTokenHash: createHash('sha256').update(launchToken).digest('hex'),
    connectionId: 'ssh-target',
    terminalProvenance
  })
}

describe('AgentHookServer authority evidence', () => {
  const servers: AgentHookServer[] = []

  afterEach(() => {
    for (const server of servers) {
      server.stop()
    }
    servers.length = 0
  })

  it('freezes pre-listen commitments separately from current-runtime observations', async () => {
    const server = new AgentHookServer()
    servers.push(server)
    seedPreRestartRow(server)

    await server.start()
    const commitments = server.getHydratedAuthorityCommitments()

    expect(commitments).toEqual([
      {
        paneKey: PANE_KEY,
        launchTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        tabId: 'tab-authority',
        worktreeId: 'repo::before',
        connectionId: 'ssh-target',
        observedAt: 100
      }
    ])
    expect(Object.isFrozen(commitments)).toBe(true)
    expect(Object.isFrozen(commitments[0])).toBe(true)
    expect(server.getCurrentAuthorityObservations()).toEqual([])
    expect(attest(server, 'launch-before-restart', 'restored')).toEqual({
      paneKey: PANE_KEY,
      source: 'hydrated_commitment'
    })

    report(server, 'launch-after-restart', 'after')

    expect(server.getHydratedAuthorityCommitments()).toBe(commitments)
    expect(JSON.stringify(commitments)).not.toContain('launch-before-restart')
    expect(server.getCurrentAuthorityObservations()).toEqual([
      expect.objectContaining({
        paneKey: PANE_KEY,
        launchTokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        connectionId: 'ssh-target',
        worktreeId: 'repo::after'
      })
    ])
    expect(JSON.stringify(server.getCurrentAuthorityObservations())).not.toContain(
      'launch-after-restart'
    )
    expect(attest(server, 'launch-before-restart', 'restored')).toBeNull()
    expect(attest(server, 'launch-before-restart', 'current_runtime')).toBeNull()

    expect(attest(server, 'launch-after-restart', 'restored')).toBeNull()
    expect(attest(server, 'launch-after-restart', 'current_runtime')).toEqual({
      paneKey: PANE_KEY,
      source: 'current_hook'
    })

    report(server, 'launch-before-restart', 'current')

    expect(attest(server, 'launch-before-restart', 'restored')).toEqual({
      paneKey: PANE_KEY,
      source: 'current_hook'
    })

    server.ingestRemote(
      {
        paneKey: SECOND_PANE_KEY,
        launchToken: 'launch-before-restart',
        tabId: 'tab-authority-2',
        payload: { state: 'working', prompt: 'duplicate', agentType: 'codex' }
      },
      'ssh-target'
    )

    expect(attest(server, 'launch-before-restart', 'restored')).toBeNull()

    server.clearStatusEntriesForConnection('ssh-target')

    expect(server.getHydratedAuthorityCommitments()).toBe(commitments)
    expect(server.getCurrentAuthorityObservations()).toEqual([])
    expect(attest(server, 'launch-before-restart', 'restored')).toEqual({
      paneKey: PANE_KEY,
      source: 'hydrated_commitment'
    })

    server.clearPaneState(PANE_KEY)

    expect(server.getHydratedAuthorityCommitments()).toBe(commitments)
    expect(attest(server, 'launch-before-restart', 'restored')).toBeNull()
  })

  it('preserves hydrated authority when stale alias cleanup does not own the stable pane', async () => {
    const server = new AgentHookServer()
    servers.push(server)
    const launchToken = 'launch-before-restart'
    seedPreRestartRow(server)
    server.registerPaneKeyAlias('tab-authority:0', PANE_KEY, 'old-pty')
    await server.start()
    report(server, launchToken, 'current')

    server.clearPaneKeyAliasesForPty('old-pty', { shouldClearStablePaneKey: () => false })

    expect(attest(server, launchToken, 'restored')).toEqual({
      paneKey: PANE_KEY,
      source: 'current_hook'
    })
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, toSshExecutionHostId } from '../../shared/execution-host'
import type { ProcessTableRow } from '../../shared/process-table-snapshot'
import { resolveRemoteForegroundEvidence } from '../providers/agent-foreground-process-batch'
import type { PtyProcessInfo } from '../providers/pty-process-info'
import type { PtyProcessInspection } from '../providers/pty-process-inspection'
import { paneKeyPtyId, ptyPaneKey, rememberPaneKeyForPty } from '../ipc/pty/pane/key-state'
import { ptyIncarnationById, ptyOwnership } from '../ipc/pty/provider/ownership-state'
import { createLocalClaudeHookProcessConfirmer } from './local-claude-hook-process'
import { AgentHookServer } from './server'
import type { EnrichedAgentHookEventPayload } from './server/server-types'
import { buildBody, PANE, postHookEvent } from './server.test-fixtures'

const PTY = 'fixture-pty'
const WORKSPACE = 'wt-1'
const INCARNATION = 'inc-current'
const AGENT = { pid: 4101, platform: 'darwin', startTime: 'claude-start' } as const
const SHELL_PID = 4100
const TTY = 'ttys005'
afterEach(() => {
  ptyOwnership.delete(PTY)
  ptyIncarnationById.delete(PTY)
  ptyPaneKey.delete(PTY)
  paneKeyPtyId.delete(PANE)
})

const rows = [
  {
    pid: SHELL_PID,
    ppid: 1,
    tty: TTY,
    pgid: SHELL_PID,
    tpgid: AGENT.pid,
    startTime: 'shell-start',
    stat: 'Ss',
    command: '/bin/zsh'
  },
  {
    pid: AGENT.pid,
    ppid: SHELL_PID,
    tty: TTY,
    pgid: AGENT.pid,
    tpgid: AGENT.pid,
    startTime: AGENT.startTime,
    stat: 'S+',
    command: '/fixture/bin/claude'
  },
  {
    pid: 4102,
    ppid: SHELL_PID,
    tty: TTY,
    pgid: 4102,
    tpgid: AGENT.pid,
    startTime: 'background-start',
    stat: 'S',
    command: '/fixture/bin/claude -p'
  }
] satisfies ProcessTableRow[]

async function fixture() {
  const server = new AgentHookServer()
  const emitted = vi.fn<(row: EnrichedAgentHookEventPayload) => void>()
  const inventory = {
    id: PTY,
    incarnationId: INCARNATION,
    paneKey: PANE,
    worktreeId: WORKSPACE,
    rootProcessId: SHELL_PID,
    cwd: '/fixture/workspace',
    title: 'Claude'
  } satisfies PtyProcessInfo
  const inspect = (processRows: readonly ProcessTableRow[] = rows, incarnation = INCARNATION) =>
    ({
      foregroundProcess: 'claude',
      hasChildProcesses: true,
      foregroundProcessEvidence: resolveRemoteForegroundEvidence(
        { rootPid: SHELL_PID, fallbackProcess: 'zsh' },
        {
          ptyId: PTY,
          ptyIncarnationId: incarnation,
          authorityGeneration: 'fixture-owner',
          observationEpoch: 1,
          capturedAgeMs: 0,
          platform: 'darwin'
        },
        processRows
      )
    }) satisfies PtyProcessInspection
  const provider = {
    listProcesses: vi.fn(async (): Promise<PtyProcessInfo[]> => [inventory]),
    inspectProcess: vi.fn(async (): Promise<PtyProcessInspection> => inspect())
  }
  server.setClaudeHookProcessConfirmer(createLocalClaudeHookProcessConfirmer(() => provider))
  await server.start({ env: 'production' })
  rememberPaneKeyForPty(PTY, PANE)
  ptyOwnership.set(PTY, LOCAL_EXECUTION_HOST_ID)
  ptyIncarnationById.set(PTY, INCARNATION)
  server.setListener(emitted)

  const discover = (connectionId: string | null = null) => {
    server.ingestTerminalStatus({
      paneKey: PANE,
      ptyId: PTY,
      tabId: 'tab-1',
      worktreeId: WORKSPACE,
      terminalHandle: 'term_fixture',
      connectionId,
      payload: { agentType: 'claude', prompt: '', state: 'waiting' }
    })
  }
  const post = async (
    session: string | undefined,
    agentProcess: string | undefined = JSON.stringify(AGENT),
    payload: Record<string, unknown> = {}
  ) => {
    const response = await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: session,
          prompt: 'Fixture task',
          ...payload
        },
        { agentProcess }
      )
    )
    expect(response.status).toBe(204)
  }
  return { server, emitted, provider, inventory, inspect, discover, post }
}

describe('local Claude first-hook identity', () => {
  it('enrolls an already discovered pane once and rejects a later reused PID or nested process', async () => {
    const { server, discover, emitted, post, provider } = await fixture()
    try {
      discover()
      expect(server.getStatusSnapshotForPane(PANE)[0]?.agentType).toBe('claude')
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      emitted.mockClear()

      await post('foreground-session')
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      expect(emitted).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          terminalHandle: 'term_fixture',
          providerSession: expect.objectContaining({ id: 'foreground-session' }),
          agentPresence: {
            agent: 'claude',
            process: AGENT,
            session: 'foreground-session',
            sessionOwner: true
          }
        })
      )
      await post('wrong-birth', JSON.stringify({ ...AGENT, startTime: 'prior-birth' }))
      await post(
        'nested-session',
        JSON.stringify({ ...AGENT, pid: 4102, startTime: 'background-start' })
      )
      expect(emitted).toHaveBeenCalledTimes(1)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id).toBe(
        'foreground-session'
      )
      await post('foreground-session', JSON.stringify(AGENT), { prompt: 'Next turn' })
      expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('Next turn')
      expect(provider.inspectProcess).toHaveBeenCalledTimes(1)
    } finally {
      server.stop()
    }
  })

  it('does not borrow a launch session carried by title discovery for a sessionless verified hook', async () => {
    const { server, discover, emitted, post } = await fixture()
    try {
      server.recordLaunchResumeIdentity({
        paneKey: PANE,
        worktreeId: WORKSPACE,
        agentType: 'claude',
        providerSession: { key: 'session_id', id: 'old-resume-source' },
        launchedAt: Date.now()
      })
      discover()
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id).toBe(
        'old-resume-source'
      )
      await post(undefined)
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession).toBeUndefined()
      expect(emitted.mock.lastCall?.[0].agentPresence).toEqual({
        agent: 'claude',
        process: AGENT,
        sessionOwner: true
      })
    } finally {
      server.stop()
    }
  })

  it.each([
    'wrong root',
    'reused PID',
    'background sibling',
    'old inspection',
    'wrong workspace',
    'remote registry'
  ])('does not attribute a hook with %s evidence', async (kind) => {
    const { server, discover, emitted, post, provider, inventory, inspect } = await fixture()
    try {
      discover()
      emitted.mockClear()
      let sender: string | undefined
      if (kind === 'wrong root') {
        inventory.rootProcessId += 100
      } else if (kind === 'reused PID') {
        sender = JSON.stringify({ ...AGENT, startTime: 'prior-birth' })
      } else if (kind === 'background sibling') {
        sender = JSON.stringify({ ...AGENT, pid: 4102, startTime: 'background-start' })
      } else if (kind === 'old inspection') {
        provider.inspectProcess.mockResolvedValueOnce(inspect(rows, 'inc-retired'))
      } else if (kind === 'wrong workspace') {
        inventory.worktreeId = 'other-workspace'
      } else {
        ptyOwnership.set(PTY, toSshExecutionHostId('remote-owner'))
      }
      await post('foreign-session', sender)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession).toBeUndefined()
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      expect(emitted).not.toHaveBeenCalled()
      if (kind === 'remote registry') {
        expect(provider.listProcesses).not.toHaveBeenCalled()
      }
    } finally {
      server.stop()
    }
  })

  it('keeps legacy name-only evidence unknown and admits a later exact hook', async () => {
    const { server, discover, post, provider } = await fixture()
    try {
      discover()
      provider.inspectProcess.mockResolvedValueOnce({
        foregroundProcess: 'claude',
        hasChildProcesses: true
      })
      await post('unverifiable-session')
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'claude',
        state: 'working',
        prompt: 'Fixture task'
      })
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession).toBeUndefined()
      expect(await server.checkAgentPresence(PANE)).toBeNull()
      await post('verified-session')
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id).toBe('verified-session')
    } finally {
      server.stop()
    }
  })

  it('discards an in-flight proof when the same PTY key is rebound', async () => {
    const { server, discover, post, provider, inspect } = await fixture()
    try {
      discover()
      provider.inspectProcess.mockImplementationOnce(async () => {
        ptyIncarnationById.set(PTY, 'inc-successor')
        return inspect()
      })
      await post('retired-session')
      expect(provider.inspectProcess).toHaveBeenCalledTimes(1)
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession).toBeUndefined()
    } finally {
      server.stop()
    }
  })

  it('does not restamp an old process or session when a replacement pane repeats its title', async () => {
    const { server, discover, post } = await fixture()
    try {
      discover()
      await post('retired-session')
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      ptyIncarnationById.set(PTY, 'inc-successor')
      expect(await server.checkAgentPresence(PANE)).toBe('unverifiable')
      discover()
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession).toBeUndefined()
    } finally {
      server.stop()
    }
  })

  it('does not look up a remote status through the local PTY provider', async () => {
    const { server, discover, post, provider } = await fixture()
    try {
      discover('ssh-owner')
      await post('local-claim')
      expect(provider.listProcesses).not.toHaveBeenCalled()
      expect(server.getStatusSnapshotForPane(PANE)[0]?.connectionId).toBe('ssh-owner')
      expect(server.getStatusSnapshotForPane(PANE)[0]?.providerSession).toBeUndefined()
    } finally {
      server.stop()
    }
  })
})

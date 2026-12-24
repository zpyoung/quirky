import { describe, expect, it } from 'vitest'
import { avatarAgentLabel } from './avatar-agent-label'
import {
  createGateHarness,
  inboxTurn,
  REMOTE_HOST,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const HANDLE = 'term_8cad44ea-5c97-4f90-939b-decdfb0a078c'
const TARGET = { kind: 'terminal', handle: HANDLE } as const
const PROMPT =
  "From the user's avatar, a correction for WRK2-27: another agent reports it found NO installed `pando` on this Mac at all (not on PATH, in a login shell or the usual global install folders), so don't assume an older installed copy exists. Check for yourself how the running digest would find `pando local --json`, and include that in what's missing. Still don't install or change Pando without the user asking."

function terminalWorld(
  harness: ReturnType<typeof createGateHarness>,
  host: string,
  worktreeId = 'folder:digest'
): void {
  harness.rpc.on(host, 'terminal.list', () => ({
    terminals: [{ handle: HANDLE, worktreeId, tabId: 'tab', leafId: 'pane', title: 'Claude Code' }]
  }))
  harness.rpc.on(host, 'worktree.ps', () => ({
    worktrees: [
      {
        worktreeId,
        displayName: 'wrk2-27-pando-local',
        repo: 'workday-digest-service',
        agents: [{ paneKey: 'tab:pane', displayName: 'Check Pando local for the digest' }]
      }
    ]
  }))
}

describe('message approval destination names', () => {
  it.each([AVATAR_LOCAL_HOST_ID, REMOTE_HOST])(
    'names the other project and job on %s before asking, without sending on decline',
    async (host) => {
      const harness = createGateHarness(inboxTurn([]))
      terminalWorld(harness, host)
      harness.rpc.on(host, 'status.get', () => ({ capabilities: ['avatar-agent.v1'] }))
      harness.rpc.on(host, 'avatarAgent.presence', () => ({
        focused: false,
        lastPersonInputAt: null
      }))
      harness.floor.outcome = 'declined'
      await expect(
        harness.gate.invoke(SESSION_ID, {
          verb: 'agent.message',
          host,
          args: { target: TARGET, text: PROMPT }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
      expect(harness.floor.holds[0]).toMatchObject({
        reasons: ['out-of-scope'],
        summary:
          'Send to Check Pando local for the digest · wrk2-27-pando-local · workday-digest-service',
        prompts: [PROMPT]
      })
      expect(harness.rpc.mutations()).toEqual([])
      harness.stores.database.close()
    }
  )

  it('keeps a readable fallback when a paired host cannot supply names', async () => {
    const harness = createGateHarness(userTurn('check it'))
    harness.rpc.on(REMOTE_HOST, 'terminal.list', () => {
      throw new Error('older host')
    })
    expect(await avatarAgentLabel(harness.rpc, REMOTE_HOST, TARGET)).toBe('the terminal agent')
    expect(
      await avatarAgentLabel(harness.rpc, REMOTE_HOST, {
        kind: 'chat',
        sessionId: 'claude_7344de3e_9dc5_4b44_8f2c_6c709f5c22d6'
      })
    ).toBe('the chat agent')
    expect(
      await avatarAgentLabel(harness.rpc, REMOTE_HOST, {
        kind: 'worker',
        workerId: 'task_d70e9b68236e',
        runId: 'run_123'
      })
    ).toBe('the worker')
    harness.stores.database.close()
  })

  it.each(['folder:digest', 'repo::/work/digest'])(
    'uses workspace and project names in %s even if the agent name is a launch code',
    async (worktreeId) => {
      const harness = createGateHarness()
      terminalWorld(harness, AVATAR_LOCAL_HOST_ID, worktreeId)
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
        worktrees: [
          {
            worktreeId,
            displayName: 'week-muted',
            repo: 'workday-digest-web',
            agents: [{ paneKey: 'tab:pane', displayName: 'worker-task_d70e9b68236e' }]
          }
        ]
      }))
      const label = await avatarAgentLabel(harness.rpc, AVATAR_LOCAL_HOST_ID, TARGET)
      expect(label).toBe('Claude Code · week-muted · workday-digest-web')
      expect(label).not.toContain('task_')
      harness.stores.database.close()
    }
  )

  it('prefers a name the person gave the pane over the agent title', async () => {
    const harness = createGateHarness()
    terminalWorld(harness, AVATAR_LOCAL_HOST_ID)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [
        {
          handle: HANDLE,
          worktreeId: 'folder:digest',
          tabId: 'tab',
          leafId: 'pane',
          paneTitle: 'My digest checker'
        }
      ]
    }))
    expect(await avatarAgentLabel(harness.rpc, AVATAR_LOCAL_HOST_ID, TARGET)).toBe(
      'My digest checker · wrk2-27-pando-local · workday-digest-service'
    )
    harness.stores.database.close()
  })

  it('never treats a bare id as a job or workspace name', async () => {
    const harness = createGateHarness()
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [{ handle: HANDLE, worktreeId: 'folder:digest', title: HANDLE }]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', () => ({
      worktree: { displayName: '47a68e95-9d8e-4032-9312-76b7d239db1c' }
    }))
    expect(await avatarAgentLabel(harness.rpc, AVATAR_LOCAL_HOST_ID, TARGET)).toBe(
      'the terminal agent'
    )
    harness.stores.database.close()
  })

  it('does not substitute a different terminal when the requested one has gone', async () => {
    const harness = createGateHarness()
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
      terminals: [{ handle: 'term_other', worktreeId: 'other', title: 'Wrong job' }]
    }))
    expect(await avatarAgentLabel(harness.rpc, AVATAR_LOCAL_HOST_ID, TARGET)).toBe(
      'the terminal agent'
    )
    harness.stores.database.close()
  })

  it('uses worktree.show and repo.list when the terminal has no process row', async () => {
    const harness = createGateHarness()
    terminalWorld(harness, AVATAR_LOCAL_HOST_ID)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({ worktrees: [] }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', () => ({
      worktree: { displayName: 'Mute a repository (Home)', repoId: 'digest' }
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
      repos: [{ id: 'digest', displayName: 'workday-digest-service' }]
    }))
    expect(await avatarAgentLabel(harness.rpc, AVATAR_LOCAL_HOST_ID, TARGET)).toBe(
      'Claude Code · Mute a repository (Home) · workday-digest-service'
    )
    harness.stores.database.close()
  })
})

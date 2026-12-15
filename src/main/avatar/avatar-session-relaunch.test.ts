import { describe, expect, it, vi } from 'vitest'
import type { AvatarDownReason, AvatarSessionState } from '../../shared/avatar/avatar-types'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import { AvatarRelaunch, type AvatarRelaunchHost } from './avatar-session-relaunch'
import { emptyAvatarSessionState, type AvatarLauncher } from './avatar-runtime-ports'

function relaunchOnMercury(options: { unattendedReady: boolean; failLaunch?: boolean }) {
  let state: AvatarSessionState = {
    ...emptyAvatarSessionState(0),
    status: 'running',
    downReason: null,
    sessionId: 'avatar-1',
    engine: MERCURY_SUPERVISOR_AGENT
  }
  const origins: (MercuryDispatchOrigin | undefined)[] = []
  const down: AvatarDownReason[] = []
  let minted = 0
  const launcher: AvatarLauncher = {
    ensureHome: async () => ({
      folderWorkspaceId: 'home',
      workspaceKey: 'folder:home',
      folderPath: '/tmp/home'
    }),
    mintSessionId: () => {
      minted += 1
      return `avatar-next-${minted}`
    },
    launch: vi.fn(async (args: Parameters<AvatarLauncher['launch']>[0]) => {
      origins.push(args.origin)
      if (options.failLaunch === true) {
        throw new Error('the chat did not start')
      }
      return { tabId: null }
    }),
    resume: vi.fn(async () => {}),
    providerConversationOf: () => null,
    sessionHealth: () => 'alive',
    onDeath: async () => () => {},
    worktreeIdOf: async () => 'home'
  }
  const host: AvatarRelaunchHost = {
    deps: {
      launcher,
      mercury: {
        engine: () => 'mercury',
        blocked: () => null,
        unattendedReady: () => options.unattendedReady
      },
      settings: () => ({
        enabled: true,
        engine: { agent: 'claude', model: null },
        fallback: null
      })
    },
    state: () => state,
    update: (patch) => {
      state = { ...state, ...patch }
    },
    retire: () => {},
    setLaunching: () => {},
    resetTurns: () => {},
    seed: async () => 'seed',
    markUp: () => {},
    goDown: async (reason) => {
      down.push(reason)
      state = { ...state, status: 'down', downReason: reason }
    },
    warn: () => {},
    now: () => 1_000
  }
  return { relaunch: new AvatarRelaunch(host), origins, down }
}

describe('who a Mercury avatar launch is from', () => {
  it('launches as you only for the start your switch asked for', async () => {
    const { relaunch, origins } = relaunchOnMercury({ unattendedReady: true })
    await relaunch.launchFresh('fresh', true)
    await relaunch.launchFresh('restart', false)
    expect(origins).toEqual([
      { kind: 'owner' },
      {
        kind: 'unattended',
        actor: 'avatar',
        reason: 'restart',
        assignmentId: null,
        budgetRef: null
      }
    ])
  })

  it('never restarts on its own without a metered budget', async () => {
    const { relaunch, origins, down } = relaunchOnMercury({ unattendedReady: false })
    await relaunch.crashed('avatar-1', 'died')
    expect(origins).toEqual([])
    expect(down).toEqual(['crashed'])
  })

  it('does not carry your start over to the retry after it fails', async () => {
    // the owner's launch fails; the crash handler's relaunch is Quirky's work, not yours
    const { relaunch, origins, down } = relaunchOnMercury({
      unattendedReady: false,
      failLaunch: true
    })
    await relaunch.launchFresh('fresh', true)
    expect(origins).toEqual([{ kind: 'owner' }])
    expect(down).toEqual(['crashed'])
  })
})

describe('native Mercury resume', () => {
  it('re-attaches and unretires the recorded Mercury session without invoking transcript import', async () => {
    let state: AvatarSessionState = {
      ...emptyAvatarSessionState(0),
      status: 'down',
      downReason: 'disabled',
      sessionId: 'claude-1',
      engine: 'claude',
      engineSessions: {
        'mercury-supervisor': { sessionId: 'mercury-1', providerSessionId: 'gw-1' }
      }
    }
    const events: string[] = []
    const launcher: AvatarLauncher = {
      ensureHome: async () => ({
        folderWorkspaceId: 'home',
        workspaceKey: 'folder:home',
        folderPath: '/tmp/home'
      }),
      mintSessionId: () => 'mercury-2',
      launch: vi.fn(async () => ({ tabId: null })),
      resume: vi.fn(async () => {
        throw new Error('hostUnsupported')
      }),
      providerConversationOf: (id) => (id === 'mercury-1' ? 'gw-1' : null),
      sessionHealth: (id) => (id === 'mercury-1' ? 'alive' : 'missing'),
      onDeath: async () => () => {},
      worktreeIdOf: async () => 'home'
    }
    const relaunch = new AvatarRelaunch({
      deps: {
        launcher,
        mercury: { engine: () => 'mercury', blocked: () => null, unattendedReady: () => false },
        settings: () => ({
          enabled: true,
          engine: { agent: 'claude', model: null },
          fallback: null
        })
      },
      state: () => state,
      update: (patch) => {
        state = { ...state, ...patch }
      },
      retire: (id) => events.push(`retire:${id}`),
      unretire: (id) => events.push(`unretire:${id}`),
      setLaunching: () => {},
      resetTurns: () => events.push('resetTurns'),
      seed: async () => 'seed',
      markUp: (how) => {
        state = { ...state, status: 'running', downReason: null }
        events.push(`markUp:${how}`)
      },
      goDown: async () => {},
      warn: () => {},
      now: () => 1_000
    })

    expect(await relaunch.resume('mercury-1', 'gw-1')).toBe(true)
    expect(launcher.resume).not.toHaveBeenCalled()
    expect(events).toEqual(['unretire:mercury-1', 'resetTurns', 'markUp:resumed'])
    expect(state).toMatchObject({
      status: 'running',
      sessionId: 'mercury-1',
      providerSessionId: 'gw-1',
      engine: MERCURY_SUPERVISOR_AGENT
    })

    // missing or mismatched provider conversations fail cleanly so the caller starts fresh
    expect(await relaunch.resume('mercury-missing', 'gw-1')).toBe(false)
    expect(await relaunch.resume('mercury-1', 'gw-other')).toBe(false)
  })
})

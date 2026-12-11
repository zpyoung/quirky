import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindAvatarUserMethods } from '../../../avatar/avatar-authority'
import { inboxItem } from '../../../avatar/avatar-gate.test-fixture'
import { running, type AvatarRig } from '../../../avatar/avatar-runtime.test-fixture'
import { setAvatarSessionIdProvider } from '../../../avatar/avatar-session-identity'
import { projectHostSetupProjectionFromRepos } from '../../../../shared/project-host-setup-projection'
import type { Repo } from '../../../../shared/repo-types'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcRequest } from '../core'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'
import { bindAvatarRuntime, bindAvatarStores } from './avatar'

// the production dispatcher and admission with only the avatar handlers registered
vi.mock('./index', async () => ({
  ALL_RPC_METHODS: (await import('./avatar')).AVATAR_METHODS
}))

const AVATAR_SESSION = 'avatar-1'
const AGENT_SESSION = 'agent-session-fedcba9876543210fedcba9876543210'

type Caller = { claim?: { agentSessionId: string }; transport?: RpcDispatchStreamingOptions }

// an agent's CLI and a plain script both reach the socket with no declared client: local-cli
const AGENT: Caller = { claim: { agentSessionId: AGENT_SESSION } }
const LOCAL_CLI: Caller = {}
const DESKTOP_UI: Caller = { transport: { caller: DESKTOP_RPC_CALLER } }
const PAIRED_PHONE: Caller = {
  transport: {
    pairedDeviceId: 'device-phone',
    clientKind: 'mobile',
    callerScope: { kind: 'mobile' }
  }
}

/** A desktop host with the avatar running, its stores and your answer methods bound. */
async function avatarHost(
  catalog: Partial<
    Pick<QuirkyRuntimeService, 'listVisibleRepos' | 'listProjects' | 'listVisibleProjectHostSetups'>
  > = {}
): Promise<{
  rig: AvatarRig
  call: (method: string, params: object, caller: Caller) => Promise<unknown>
}> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads getRuntimeId, and the Rules view reads the supplied catalog methods.
  const runtime = { getRuntimeId: () => 'runtime-test', ...catalog } as QuirkyRuntimeService
  const rig = await running()
  bindAvatarStores(runtime, rig.stores)
  bindAvatarRuntime(runtime, rig.runtime)
  bindAvatarUserMethods(runtime, {
    stores: rig.stores,
    userDataPath: () => '/nonexistent/avatar-rpc-test'
  })
  setAvatarSessionIdProvider(() => rig.runtime.currentSessionId())
  const dispatcher = new RpcDispatcher({ runtime })
  return {
    rig,
    call: (method, params, caller) => {
      const request: RpcRequest = {
        id: 'rpc_1',
        authToken: 'token',
        method,
        params,
        ...(caller.claim ? { caller: caller.claim } : {})
      }
      return dispatcher.dispatch(request, caller.transport)
    }
  }
}

type UserMethodCase = {
  method: string
  /** Sets up what the call acts on; `applied` reports whether the call's effect landed. */
  arrange(rig: AvatarRig): { params: object; applied(result: unknown): boolean }
}

const USER_METHODS: UserMethodCase[] = [
  {
    method: 'avatar.answer',
    arrange: (rig) => {
      const item = rig.stores.inbox.save(
        inboxItem({ kind: 'reopened', holdKey: 'reopened:itm_1', state: 'direct' })
      )
      return {
        params: { itemId: item.id, text: 'keep it' },
        applied: () => rig.stores.inbox.get(item.id)?.state === 'resolved'
      }
    }
  },
  {
    method: 'avatar.reopen',
    arrange: (rig) => {
      const item = rig.stores.inbox.save(
        inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused', state: 'settled' })
      )
      return {
        params: { itemId: item.id },
        applied: () => rig.stores.inbox.findByHoldKey(`reopened:${item.id}`, ['direct']) !== null
      }
    }
  },
  {
    method: 'avatar.ruleConfirm',
    arrange: (rig) => {
      const rule = rig.stores.rules.add(
        {
          text: 'merge when green',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null },
          coversKinds: ['ask', 'failed']
        },
        'avatar'
      )
      return {
        params: { ruleId: rule.id, coversKinds: ['ask'] },
        applied: () => {
          const stored = rig.stores.rules.get(rule.id)
          return stored?.state === 'active' && stored.coversKinds?.join() === 'ask'
        }
      }
    }
  },
  {
    method: 'avatar.ruleRemove',
    arrange: (rig) => {
      const rule = rig.stores.rules.add(
        {
          text: 'never merge on Fridays',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null }
        },
        'user'
      )
      return {
        params: { ruleId: rule.id },
        applied: () => !rig.stores.rules.listLive().some((live) => live.id === rule.id)
      }
    }
  },
  {
    method: 'avatar.setEnabled',
    arrange: (rig) => ({
      params: { enabled: false },
      applied: () => rig.runtime.state().downReason === 'disabled'
    })
  },
  {
    method: 'avatar.thread',
    arrange: () => ({
      params: {},
      applied: (result) =>
        typeof result === 'object' &&
        result !== null &&
        'result' in result &&
        JSON.stringify(result.result) ===
          JSON.stringify({ sessionId: AVATAR_SESSION, tabId: 'tab-1', worktreeId: 'folder:home-1' })
    })
  },
  {
    method: 'avatar.checkGet',
    arrange: (rig) => {
      const check = rig.stores.checks.record({
        sessionId: AVATAR_SESSION,
        turnId: 'turn-1',
        verb: 'hostedReview.show',
        target: null,
        facts: { label: 'PR #418', state: 'open' }
      })
      return {
        params: { checkId: check.id },
        applied: (result) => JSON.stringify(result).includes(check.id)
      }
    }
  }
]

describe('the avatar.* surface through admission', () => {
  afterEach(() => {
    setAvatarSessionIdProvider(null)
  })

  describe.each([
    ['an agent', AGENT],
    ['a local script', LOCAL_CLI]
  ])('from %s', (_label, caller) => {
    it.each(USER_METHODS)('refuses $method and changes nothing', async ({ method, arrange }) => {
      const { rig, call } = await avatarHost()
      const { params, applied } = arrange(rig)

      const response = await call(method, params, caller)

      expect(response).toMatchObject({
        ok: false,
        error: { code: 'unauthorized', data: { reason: 'caller_not_allowed' } }
      })
      expect(applied(response)).toBe(false)
      expect(rig.runtime.state().status).toBe('running')
    })
  })

  describe.each([
    ['the desktop UI', DESKTOP_UI],
    ['a paired phone', PAIRED_PHONE]
  ])('from %s', (_label, caller) => {
    it.each(USER_METHODS)('runs $method', async ({ method, arrange }) => {
      const { rig, call } = await avatarHost()
      const { params, applied } = arrange(rig)

      const response = await call(method, params, caller)

      expect(response).toMatchObject({ ok: true })
      expect(applied(response)).toBe(true)
    })
  })

  it('labels a project from the serving owner only and stops naming it after retirement', async () => {
    const repo = (displayName: string): Repo => ({
      id: 'shared-folder',
      path: '/fixture/shared-folder',
      displayName,
      kind: 'folder',
      badgeColor: 'blue',
      addedAt: 1
    })
    const fixtureOwner = async (name: string) => {
      const local = repo(name)
      const foreign = {
        ...repo('Other runtime match'),
        executionHostId: 'runtime:unrelated' as const
      }
      const { projects, setups } = projectHostSetupProjectionFromRepos([local])
      const projectId = projects[0].id
      const foreignSetups = projectHostSetupProjectionFromRepos([foreign]).setups
      let registered = true
      const host = await avatarHost({
        listProjects: () => projects,
        listVisibleRepos: () => (registered ? [foreign, local] : [foreign]),
        listVisibleProjectHostSetups: () =>
          registered ? [...foreignSetups, ...setups] : foreignSetups
      })
      const rule = host.rig.stores.rules.add(
        {
          text: 'Keep this checklist',
          kind: 'judgment',
          action: null,
          scope: { kind: 'project', id: projectId },
          coversKinds: ['ask']
        },
        'avatar'
      )
      return {
        ...host,
        projectId,
        rule,
        retire() {
          registered = false
        }
      }
    }
    const north = await fixtureOwner('North folder')
    const south = await fixtureOwner('South folder')
    expect(north.projectId).toBe(south.projectId)
    expect(await north.call('avatar.rules', {}, DESKTOP_UI)).toMatchObject({
      ok: true,
      result: { rules: [north.rule], projectScopeNames: { [north.projectId]: 'North folder' } }
    })
    expect(await south.call('avatar.rules', {}, PAIRED_PHONE)).toMatchObject({
      ok: true,
      result: { rules: [south.rule], projectScopeNames: { [north.projectId]: 'South folder' } }
    })
    const cli = await north.call('avatar.rules', {}, LOCAL_CLI)
    expect(cli).toMatchObject({ ok: true, result: { rules: [north.rule] } })
    expect(cli).not.toHaveProperty('result.projectScopeNames')

    north.retire()
    const retired = await north.call('avatar.rules', {}, DESKTOP_UI)
    expect(retired).toMatchObject({ ok: true, result: { rules: [north.rule] } })
    expect(retired).not.toHaveProperty(['result', 'projectScopeNames', north.projectId])
  })

  it.each(['avatar.state', 'avatar.log', 'avatar.rules'])(
    'lets a local script read %s',
    async (method) => {
      const { rig, call } = await avatarHost()
      rig.stores.rules.add(
        {
          text: 'never merge on Fridays',
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null }
        },
        'user'
      )

      const response = await call(method, {}, LOCAL_CLI)

      expect(response).toMatchObject({ ok: true })
      const expected = {
        'avatar.state': { session: { status: 'running', sessionId: AVATAR_SESSION } },
        'avatar.log': {
          entries: expect.arrayContaining([expect.objectContaining({ kind: 'up' })])
        },
        'avatar.rules': { rules: [expect.objectContaining({ text: 'never merge on Fridays' })] }
      }[method]
      expect(response).toMatchObject({ result: expected })
    }
  )
})

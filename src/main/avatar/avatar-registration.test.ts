import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { AVATAR_RUNTIME_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { DEFAULT_AVATAR_SETTINGS } from '../../shared/avatar/avatar-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { record as sessionRecord } from '../native-chat/agent-session-wire/structured-agent-session-restart-resume-test-harness'
import type { Store } from '../persistence'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { agentSessionRuntimeIncarnation } from '../runtime/agent-session-runtime-attribution'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { AVATAR_METHODS, bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { NEEDS_YOU_METHODS } from '../runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { avatarHoldFor, createAvatarAuthority } from './avatar-authority'
import { AvatarDatabase } from './avatar-database'
import { AvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { startAvatarHold } from './avatar-hold-startup'
import { avatarHomePaths } from './avatar-home'
import { resolveAvatarToolProfile } from './avatar-launch-binding'
import { decisionOfferInput } from './avatar-offer-inputs'
import { startAvatar } from './avatar-registration'
import { avatarRuntimeCapabilities } from './avatar-runtime-capability'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { emptyAvatarSessionState } from './avatar-runtime-ports'
import { fakeHost } from './avatar-runtime.test-fixture'
import { isAvatarSession, isProtectedAvatarSession } from './avatar-session-identity'
import { createAvatarSessionStateFile } from './avatar-session-state-file'
import { createAvatarStores } from './avatar-stores'

const quit = vi.hoisted(() => {
  const handlers: (() => void)[] = []
  return { handlers }
})

vi.mock('electron', () => ({
  app: {
    once: (event: string, handler: () => void) => {
      if (event === 'will-quit') {
        quit.handlers.push(handler)
      }
    }
  }
}))

function createRuntime(id = 'runtime-test', ports: object = {}): QuirkyRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixtures provide only the runtime ports reached by inert registration.
  return {
    getRuntimeId: () => id,
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: id }),
    ...ports
  } as QuirkyRuntimeService
}

function startOn(isServeMode: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup with the avatar off reads settings, subscribes to changes and names the profile directory, nothing else.
  const store = {
    getSettings: () => ({
      avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
    }),
    updateSettings: () => {},
    onSettingsChanged: () => () => {},
    getProfileStorageDirectory: () => '/nonexistent/avatar-registration-test'
  } as unknown as Store
  return startAvatar(createRuntime(), store, {
    stores: createAvatarStores(new AvatarDatabase(':memory:')),
    userDataPath: '/nonexistent/avatar-registration-test',
    isServeMode
  })
}

describe('avatar.v1', () => {
  afterEach(() => {
    for (const handler of quit.handlers.splice(0)) {
      handler()
    }
  })

  it('is published by a desktop host that built the avatar runtime, switched on or not, until it quits', () => {
    expect(avatarRuntimeCapabilities()).toEqual([])

    const avatar = startOn(false)

    expect(avatar).not.toBeNull()
    expect(avatarRuntimeCapabilities()).toEqual([AVATAR_RUNTIME_CAPABILITY])
    quit.handlers.splice(0).forEach((handler) => handler())
    expect(avatarRuntimeCapabilities()).toEqual([])
  })

  it('is absent on a headless quirky serve host, which builds no avatar', () => {
    expect(startOn(true)).toBeNull()

    expect(avatarRuntimeCapabilities()).toEqual([])
  })
})

it('resumes an interrupted inbox batch when turned on without restarting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-avatar-registration-'))
  testState.dir = dir
  const database = new AvatarDatabase(':memory:')
  try {
    const store = createStore()
    store.updateSettings({
      avatar: {
        ...DEFAULT_AVATAR_SETTINGS,
        enabled: false,
        engine: { agent: 'codex', model: null }
      }
    })
    const stores = createAvatarStores(database)
    stores.deliveries.insertSendingBatch('batch-interrupted', ['item-already-purged'])
    const avatar = startAvatar(createRuntime(), store, {
      stores,
      userDataPath: dir,
      isServeMode: false
    })
    if (avatar === null) {
      throw new Error('Expected an avatar on a desktop host')
    }

    expect(stores.deliveries.getBatch('batch-interrupted')?.state).toBe('sending')
    await avatar.setEnabled(true)
    expect(stores.deliveries.getBatch('batch-interrupted')?.state).toBe('sent')
  } finally {
    quit.handlers.splice(0).forEach((handler) => handler())
    database.close()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('collects a decision once per enabled owner cycle and keeps Needs you wired while off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-avatar-collection-'))
  testState.dir = dir
  const database = new AvatarDatabase(':memory:')
  const unrelatedDatabase = new AvatarDatabase(':memory:')
  const unrelatedHold = new AvatarHold({
    hostId: AVATAR_LOCAL_HOST_ID,
    persistence: createInboxStoreHoldPersistence(createAvatarStores(unrelatedDatabase).inbox),
    deliver: async () => false,
    hasReceipt: () => false
  })
  const runtime = createRuntime()
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...AVATAR_METHODS, ...NEEDS_YOU_METHODS]
  })
  const unrelated = new RpcDispatcher({
    runtime: createRuntime('unrelated-owner'),
    methods: AVATAR_METHODS
  })
  const desktop = { caller: DESKTOP_RPC_CALLER, clientKind: 'runtime' } as const
  const enable = (enabled: boolean) => ({
    id: 'avatar-switch',
    authToken: 'fixture',
    method: 'avatar.setEnabled',
    params: { enabled }
  })
  const setEnabled = (enabled: boolean) => dispatcher.dispatch(enable(enabled), desktop)
  const decision = (id: string) =>
    decisionOfferInput({
      workstreamId: 'collection-fixture',
      worktreeId: 'folder:collection-fixture',
      decision: {
        id,
        floor: null,
        source: { kind: 'orchestrator', workerSessionId: null, requestId: null }
      },
      question: `Synthetic decision ${id}`,
      canMove: false
    })
  const lease = { avatarHostId: 'inert-fixture-avatar', expiresAt: Date.now() + 60_000 }
  try {
    const store = createStore()
    store.updateSettings({
      avatar: { ...DEFAULT_AVATAR_SETTINGS, engine: { agent: 'codex', model: null } }
    })
    const stores = createAvatarStores(database)
    const options = { stores, userDataPath: dir, isServeMode: false }
    const hold = startAvatarHold(runtime, store, options)
    const avatar = startAvatar(runtime, store, options)
    if (avatar === null) {
      throw new Error('Expected an avatar on the fixture desktop')
    }
    const wake = vi.spyOn(avatar, 'wake')
    expect(await dispatcher.dispatch(enable(true))).toMatchObject({
      ok: false,
      error: { data: { reason: 'caller_not_allowed' } }
    })
    expect(await unrelated.dispatch(enable(true), desktop)).toMatchObject({
      ok: false,
      error: { data: { reason: 'avatar_disabled' } }
    })
    expect(store.getSettings().avatar?.enabled).toBe(false)

    const assertDecisions = async (expected: { holdKey: string; state: string }[]) => {
      const snapshot = await dispatcher.dispatch(
        { id: 'snapshot', authToken: 'fixture', method: 'needsYou.snapshot', params: {} },
        desktop
      )
      expect(snapshot).toMatchObject({
        ok: true,
        result: { items: expected.map((item) => expect.objectContaining(item)) }
      })
    }
    const off = decision('off')
    expect(hold.offer(off)).toBe('direct')
    await assertDecisions([{ holdKey: off.holdKey, state: 'direct' }])
    hold.resolveHoldKey(off.holdKey)

    const offerWhileEnabled = async (id: string, expectedWakeCount: number) => {
      expect(await setEnabled(true)).toMatchObject({ ok: true })
      expect(avatar.state().downReason).toBe('no-eligible-engine')
      hold.setPresence(lease)
      const item = decision(id)
      expect(hold.offer(item)).toBe('held')
      expect(hold.offer(item)).toBe('held')
      expect(wake).toHaveBeenCalledTimes(expectedWakeCount)
      expect(wake).toHaveBeenLastCalledWith(
        expect.objectContaining({
          items: [expect.objectContaining({ holdKey: item.holdKey, state: 'held' })]
        })
      )
      await assertDecisions([{ holdKey: item.holdKey, state: 'held' }])
      hold.resolveHoldKey(item.holdKey)
      return item
    }
    await offerWhileEnabled('first', 1)
    expect(await setEnabled(false)).toMatchObject({ ok: true })
    // A deliberately live fixture lease makes a stale collection callback observable while off.
    const disabled = decision('disabled')
    hold.setPresence(lease)
    expect(hold.offer(disabled)).toBe('held')
    await assertDecisions([{ holdKey: disabled.holdKey, state: 'held' }])
    expect(wake).toHaveBeenCalledTimes(1)
    hold.resolveHoldKey(disabled.holdKey)

    const second = await offerWhileEnabled('second', 2)
    unrelatedHold.setPresence(lease)
    expect(unrelatedHold.offer(second)).toBe('held')
    await assertDecisions([])
    expect(wake).toHaveBeenCalledTimes(2)
  } finally {
    unrelatedHold.dispose()
    quit.handlers.splice(0).forEach((handler) => handler())
    unrelatedDatabase.close()
    database.close()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('requires the exact Home session and a live local owner before acting as Avatar', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-avatar-identity-'))
  testState.dir = dir
  const database = new AvatarDatabase(':memory:')
  const avatarId = 'agent-session-0123456789abcdef0123456789abcdef'
  const ordinaryId = 'agent-session-fedcba9876543210fedcba9876543210'
  const homeId = 'identity-home'
  const homeKey = `folder:${homeId}`
  const base = sessionRecord()
  const owner = { pid: 42, hostId: 'identity-host', processStartTimeMs: 1, spawnToken: '' }
  const live: AgentSessionRecord = {
    ...base,
    sessionId: avatarId,
    location: { ...base.location, workspaceKind: 'folder', workspaceId: homeId },
    provider: 'claude',
    providerHandleChain: [],
    lease: {
      ...base.lease,
      sessionId: avatarId,
      claimStatus: 'live',
      ownerProcess: { ...owner, runtime: agentSessionRuntimeIncarnation() }
    }
  }
  const ordinary = {
    ...live,
    sessionId: ordinaryId,
    lease: { ...live.lease, sessionId: ordinaryId }
  }
  const records = new Map([
    [avatarId, live],
    [ordinaryId, ordinary]
  ])
  const fixture = fakeHost()
  const recordStore = { getRecord: (id: string) => records.get(id) ?? null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this inert host implements Avatar's journal and feeds and provides the session record lookup it reads.
  const host = { ...fixture.host, deps: { store: recordStore } } as StructuredAgentSessionHost
  try {
    const store = createStore()
    const profile = store.getProfileStorageDirectory()
    store.updateSettings({ avatar: DEFAULT_AVATAR_SETTINGS })
    createAvatarSessionStateFile(() => profile).save({
      ...emptyAvatarSessionState(1),
      status: 'running',
      downReason: null,
      sessionId: avatarId,
      homeWorkspaceKey: homeKey,
      engine: 'claude'
    })
    const runtime = createRuntime('identity-owner', {
      ensureStructuredAgentSessionHost: async () => {},
      openAgentSessionRecordStore: async () => ({ onDeathEvidence: () => () => {} }),
      listProjectGroups: () => [],
      listFolderWorkspaces: () => [{ id: homeId, folderPath: avatarHomePaths(profile).folderPath }],
      showTerminalWorkspaceLaunchScope: async () => ({ id: homeKey })
    })
    const stores = createAvatarStores(database)
    bindAvatarStores(runtime, stores)
    setStructuredAgentSessionHost(host)
    const avatar = startAvatar(runtime, store, { stores, userDataPath: dir, isServeMode: false })
    if (!avatar) {
      throw new Error('Expected a desktop Avatar runtime')
    }
    const { gate } = createAvatarAuthority({
      runtime,
      stores,
      userDataPath: dir,
      session: avatar,
      hold: avatarHoldFor(runtime).port
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: AVATAR_METHODS })
    const read = (method: string) =>
      dispatcher.dispatch(
        { id: method, authToken: '', method, params: {} },
        { caller: DESKTOP_RPC_CALLER }
      )
    const invoke = (id: string) => gate.invoke(id, { verb: 'avatar.log', args: {} })
    const refused = async (id: string) => {
      expect(isAvatarSession(id)).toBe(false)
      await expect(invoke(id)).rejects.toMatchObject({ code: 'caller_not_allowed' })
    }
    const noThread = async () => {
      expect(avatar.wake({ batchId: 'inert', items: [], userActions: [], openedAt: 1 })).toBe(false)
      expect(await read('avatar.thread')).toMatchObject({ ok: false })
      expect(await read('avatar.state')).toMatchObject({
        ok: true,
        result: { session: { sessionId: null } }
      })
    }

    await refused(avatarId)
    await noThread()
    store.updateSettings({ avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled: true } })
    await avatar.start()
    expect(isAvatarSession(avatarId)).toBe(true)
    expect(await read('avatar.thread')).toMatchObject({
      ok: true,
      result: { sessionId: avatarId, worktreeId: homeKey }
    })
    await expect(invoke(avatarId)).resolves.toMatchObject({
      result: { entries: expect.any(Array) }
    })
    expect(resolveAvatarToolProfile(live)?.mcpServers.quirky).toBeDefined()

    await refused(ordinaryId)
    expect(isProtectedAvatarSession(ordinaryId)).toBe(true)
    expect(() => resolveAvatarToolProfile(ordinary)).toThrow(/only the avatar runs/)

    records.set(avatarId, { ...live, lease: { ...live.lease, handoffStage: 'recovering' } })
    await refused(avatarId)
    await noThread()

    records.set(avatarId, {
      ...live,
      location: { ...live.location, executionHostId: 'runtime:other-fixture-owner' }
    })
    await refused(avatarId)
    await noThread()

    for (const runtime of ['previous-fixture-incarnation', undefined]) {
      const ownerProcess = runtime === undefined ? owner : { ...owner, runtime }
      records.set(avatarId, { ...live, lease: { ...live.lease, ownerProcess } })
      await refused(avatarId)
      await noThread()
    }

    records.delete(avatarId)
    await refused(avatarId)
    await noThread()

    records.set(avatarId, {
      ...live,
      lease: { ...live.lease, ownerProcess: null, claimStatus: 'released' }
    })
    await refused(avatarId)
    expect(await read('avatar.thread')).toMatchObject({
      ok: true,
      result: { sessionId: avatarId }
    })

    setStructuredAgentSessionHost(null)
    await refused(avatarId)
    await noThread()
    quit.handlers.splice(0).forEach((handler) => handler())
    expect(resolveAvatarToolProfile(live)).toBeNull()
  } finally {
    quit.handlers.splice(0).forEach((handler) => handler())
    setStructuredAgentSessionHost(null)
    database.close()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

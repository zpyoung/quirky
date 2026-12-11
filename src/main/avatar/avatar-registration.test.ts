import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { DEFAULT_AVATAR_SETTINGS } from '../../shared/avatar/avatar-types'
import type { Store } from '../persistence'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { AVATAR_METHODS } from '../runtime/rpc/methods/avatar'
import { NEEDS_YOU_METHODS } from '../runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { AvatarDatabase } from './avatar-database'
import { AvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { startAvatarHold } from './avatar-hold-startup'
import { decisionOfferInput } from './avatar-offer-inputs'
import { startAvatar } from './avatar-registration'
import { avatarRuntimeCapabilities } from './avatar-runtime-capability'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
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

function createRuntime(id = 'runtime-test'): QuirkyRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fixtures never launch an eligible engine; the RPCs read only identity and display name.
  return {
    getRuntimeId: () => id,
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: id })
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

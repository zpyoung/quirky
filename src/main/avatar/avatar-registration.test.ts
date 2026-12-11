import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { DEFAULT_AVATAR_SETTINGS } from '../../shared/avatar/avatar-types'
import type { Store } from '../persistence'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { AvatarDatabase } from './avatar-database'
import { startAvatar } from './avatar-registration'
import { avatarRuntimeCapabilities } from './avatar-runtime-capability'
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

function createRuntime(): QuirkyRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never launch an eligible engine; startup needs only the runtime ID.
  return { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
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

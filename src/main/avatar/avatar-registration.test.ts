import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../shared/avatar/avatar-capability'
import type { Store } from '../persistence'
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

function startOn(isServeMode: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with the avatar switched off, startup reads only getRuntimeId and builds bindings keyed by this object.
  const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup with the avatar off reads settings, subscribes to changes and names the profile directory, nothing else.
  const store = {
    getSettings: () => ({
      avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
    }),
    updateSettings: () => {},
    onSettingsChanged: () => () => {},
    getProfileStorageDirectory: () => '/nonexistent/avatar-registration-test'
  } as unknown as Store
  return startAvatar(runtime, store, {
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

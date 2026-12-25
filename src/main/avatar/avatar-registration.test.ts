import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { AvatarDatabase } from './avatar-database'
import { resolveAvatarToolProfile } from './avatar-launch-binding'
import { startAvatar } from './avatar-registration'
import { avatarRuntimeCapabilities } from './avatar-runtime-capability'
import { emptyAvatarSessionState } from './avatar-runtime-ports'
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

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const handler of quit.handlers.splice(0)) {
    handler()
  }
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function avatarStore(enabled: () => boolean, profileDirectory: string): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup and the tool profile read settings, subscribe to changes and name the profile directory, nothing else.
  return {
    getSettings: () => ({
      avatar: { enabled: enabled(), engine: { agent: 'claude', model: null }, fallback: null }
    }),
    updateSettings: () => {},
    onSettingsChanged: () => () => {},
    getProfileStorageDirectory: () => profileDirectory
  } as unknown as Store
}

function startOn(isServeMode: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with the avatar switched off, startup reads only getRuntimeId and builds bindings keyed by this object.
  const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
  return startAvatar(
    runtime,
    avatarStore(() => false, '/nonexistent/avatar-registration-test'),
    {
      stores: createAvatarStores(new AvatarDatabase(':memory:')),
      userDataPath: '/nonexistent/avatar-registration-test',
      isServeMode
    }
  )
}

const AVATAR_SESSION_ID = 'agent-session-0123456789abcdef0123456789abcdef'

/** The avatar's running chat as startup binds it, with an MCP client in Claude's place. */
async function runningAvatarChat() {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'avatar-registration-'))
  const askDb = new AskDb(':memory:')
  cleanups.push(() => {
    askDb.close()
    rmSync(profileDirectory, { recursive: true, force: true })
  })
  createAvatarSessionStateFile(() => profileDirectory).save({
    ...emptyAvatarSessionState(1),
    status: 'running',
    downReason: null,
    sessionId: AVATAR_SESSION_ID,
    engine: 'claude'
  })
  const registry = new AskRegistry(askDb)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a held settings.set reads the runtime id, the current settings and the ask registry, nothing else.
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    getClientSettings: () => ({ compactWorktreeCards: false }),
    getAskServices: () => ({ registry })
  } as unknown as QuirkyRuntimeService
  // switched on only after startup, so the delayed session start is never scheduled
  let enabled = false
  startAvatar(
    runtime,
    avatarStore(() => enabled, profileDirectory),
    {
      stores: createAvatarStores(new AvatarDatabase(':memory:')),
      userDataPath: profileDirectory,
      isServeMode: false
    }
  )
  enabled = true
  const server = resolveAvatarToolProfile({
    sessionId: AVATAR_SESSION_ID,
    location: { workspaceKind: 'folder', workspaceId: 'avatar-home' }
  })?.mcpServers.quirky
  if (!server) {
    throw new Error('The avatar chat has no quirky server')
  }
  const claude = new Client({ name: 'claude', version: '1.0.0' })
  const [claudeTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.instance.connect(serverTransport)
  await claude.connect(claudeTransport)
  return { claude, registry }
}

describe('avatar.v1', () => {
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

describe('the avatar chat startup binds', () => {
  it('closes the approval card when Stop cancels the call waiting on it', async () => {
    const { claude, registry } = await runningAvatarChat()
    const cardOpened = new Promise<string>((resolve) => {
      registry.onAskChanged((event) => resolve(event.askId))
    })
    const stop = new AbortController()
    const call = claude.callTool(
      {
        name: 'quirky',
        arguments: { verb: 'settings.set', args: { compactWorktreeCards: true } }
      },
      undefined,
      { signal: stop.signal }
    )
    const askId = await cardOpened

    stop.abort()
    await expect(call).rejects.toThrow()
    // the cancellation reaches the card through promise callbacks alone
    await new Promise((resolve) => setImmediate(resolve))

    expect(registry.listOpen()).toEqual([])
    expect(registry.answer(askId, { allow: { value: true, source: 'input' } }, [])).toEqual({
      committed: false
    })
  })
})

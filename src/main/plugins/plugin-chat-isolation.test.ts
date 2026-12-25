import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sessionAccessSupportResult } from '../../shared/plugins/session-access'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import {
  CHAT,
  dispatch,
  plugin,
  read,
  rest,
  restart,
  rig,
  running,
  start,
  installPluginChatRig,
  write
} from './plugin-chat-test-rig'

installPluginChatRig()

const isolation = 'no-personal-settings'

function writeSettings(folder: string, settings: object): void {
  mkdirSync(join(rig.root, folder), { recursive: true })
  writeFileSync(join(rig.root, folder, 'settings.json'), JSON.stringify(settings))
}

async function support(agent: string) {
  return sessionAccessSupportResult.parse(
    await dispatch('sessions.accessSupport', { projectKey: 'project:a', agent })
  )
}

describe('an isolated chat', () => {
  it('needs its own contract', async () => {
    const who = plugin(['sessions.chats'])
    await expect(dispatch('sessions.startChat', { ...CHAT, isolation }, who)).rejects.toThrow(
      'unsupported_contract'
    )
    await expect(
      dispatch('sessions.accessSupport', { projectKey: 'project:a', agent: 'claude' }, who)
    ).rejects.toThrow('unsupported_contract')
    expect(rig.store.listRecords()).toEqual([])
  })

  it('stays isolated at every start, and has no limits to tell', async () => {
    const sessionId = await running(undefined, { isolation })
    await rest(sessionId)
    await restart()
    expect((await read(sessionId)).limits).toBeNull()

    await write(sessionId, 'Go on')

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({ isIsolated: true })
  })

  it('keeps its limits beside it', async () => {
    const sessionId = await running({ activeMs: 60_000 }, { isolation })
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({
      isIsolated: true,
      activeMs: 60_000
    })
  })

  it.each([
    { name: 'without', first: { isolation }, second: {} },
    { name: 'with', first: {}, second: { isolation } }
  ])('refuses a repeat that asks for a chat $name isolation', async ({ first, second }) => {
    await running(undefined, first)
    expect(await start(second)).toMatchObject({ status: 'refused', code: 'launch_failed' })
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it.each([
    {
      name: 'Codex',
      chat: { agent: 'codex', model: 'gpt-5' },
      prepare: () => {},
      reason: "Codex always has a shell and reads its own settings, so Quirky can't isolate it."
    },
    {
      name: 'a Claude that signs in through the settings of the person',
      chat: {},
      prepare: () => writeSettings('claude-home', { apiKeyHelper: '/bin/key' }),
      reason: "Claude signs in through your own settings here, so Quirky can't isolate it."
    },
    {
      name: 'a project that changes the sandbox',
      chat: {},
      prepare: () => writeSettings('workspace/.claude', { sandbox: {} }),
      reason:
        "The project's own Claude settings change the sandbox, or open folders or websites outside it, so Quirky can't isolate Claude here."
    }
  ])('refuses $name and starts nothing', async ({ chat, prepare, reason }) => {
    prepare()
    expect(await start({ ...chat, isolation })).toEqual({
      status: 'refused',
      code: 'access_unsupported',
      reason
    })
    expect(rig.store.listRecords()).toEqual([])
  })

  it('tells a person who writes in it why it cannot start', async () => {
    const sessionId = await running(undefined, { isolation })
    await rest(sessionId)
    rig.adapter.acquire.mockRejectedValueOnce(
      new AgentSessionPreSpawnError(new Error('No'), { reason: 'isolationUnavailable' })
    )

    await write(sessionId, 'Go on')

    await vi.waitFor(async () => {
      const { submissions } = await rig.host.journalSnapshot(sessionId)
      expect(submissions.at(-1)?.rejection).toMatchObject({ kind: 'isolationUnavailable' })
    })
  })
})

describe('what an isolated chat can be promised', () => {
  it('claims nothing about files outside the workspace, and says what is not proven', async () => {
    expect(await support('claude')).toEqual({
      isolated: true,
      readOnlyTools: ['Read', 'Grep', 'Glob'],
      filesOutsideWorkspace: 'not-denied',
      reason: expect.stringContaining('Not proven yet on a Mac where Claude is signed in')
    })
  })

  it('says why an agent cannot be isolated', async () => {
    expect(await support('omp')).toMatchObject({
      isolated: false,
      reason: expect.stringContaining("so it can't isolate it")
    })
    writeSettings('claude-home', { env: { ANTHROPIC_API_KEY: 'key' } })
    expect(await support('claude')).toMatchObject({
      isolated: false,
      reason: "Claude signs in through your own settings here, so Quirky can't isolate it."
    })
  })
})

// What stands between the practice agent's files and a worker process, and what outlives them.

import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getUserPluginsDir } from '../plugins/plugin-discovery'
import { installPluginFromLocalPath } from '../plugins/plugin-install'
import { testState } from '../persistence-test-harness'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import {
  openDurableChatHost,
  PI_DURABLE_AGENT,
  PI_DURABLE_PLUGIN,
  type DurableChatHost
} from './durable-chat.test-support'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const SESSION = 'session-durable'
const WAIT = { timeout: 20_000, interval: 25 }
const ACCEPTED = { ok: true, result: { ok: true } }
const UNSUPPORTED = 'structured_agent_session_unsupported'

let host: DurableChatHost

afterEach(() => host.dispose())

async function openHost(): Promise<void> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  host = await openDurableChatHost()
}

const answered = (text: string) =>
  vi.waitFor(async () => {
    expect((await host.conversation(SESSION)).at(-1)?.[1]).toContain(text)
    expect(host.status(SESSION)).toBe('idle')
  }, WAIT)

const startedAnySession = () => existsSync(join(testState.dir, 'pi-durable-sessions'))

const lastSubmission = async () => (await host.journal(SESSION)).submissions.at(-1)

describe('the Pi Durable plugin', () => {
  it('runs nothing until a person allows its agent', async () => {
    await openHost()
    const { worktree } = host.folderWorkspace()
    host.startPlugins()
    const row = await host.pendingRow()
    expect(row).toMatchObject({ state: 'pending', agent: { driver: 'pi-durable' } })

    const create = await host.createChat(SESSION, worktree, { text: 'hello' })
    expect(JSON.stringify(create)).toContain(UNSUPPORTED)
    expect(structuredAgentRoster.find(PI_DURABLE_AGENT)).toBeNull()

    await host.decide(row, 'decline')
    const declined = await host.createChat(SESSION, worktree, { text: 'hello' })
    expect(JSON.stringify(declined)).toContain(UNSUPPORTED)
    expect(startedAnySession()).toBe(false)
  }, 90_000)

  it('runs nothing of a worker replaced after its approval', async () => {
    await openHost()
    const { worktree } = host.folderWorkspace()
    host.store.updateSettings({ devPluginPaths: [] })
    await expect(
      installPluginFromLocalPath({
        pluginsDir: getUserPluginsDir(testState.dir),
        sourcePath: host.plugin,
        hostVersion: '2026.1224.0'
      })
    ).resolves.toMatchObject({ ok: true })
    host.startPlugins()
    const program = await host.approve()
    await expect(host.createChat(SESSION, worktree, { text: 'hello' })).resolves.toMatchObject(
      ACCEPTED
    )
    await answered('Finished after 1 user messages')
    await host.call('agentSession.close', { sessionId: SESSION })

    const marker = join(testState.dir, 'replaced-ran')
    chmodSync(program, 0o755)
    writeFileSync(
      program,
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, '')\n`
    )
    await host.send(SESSION, 'again')
    await vi.waitFor(async () => {
      expect(await lastSubmission()).toMatchObject({ dispatchState: 'rejected' })
    }, WAIT)
    expect(existsSync(marker)).toBe(false)
  }, 90_000)

  it('keeps old chats readable while it is off, and starts nothing in its place', async () => {
    await openHost()
    const { worktree } = host.folderWorkspace()
    host.startPlugins()
    await host.approve()
    await host.createChat(SESSION, worktree, { text: 'hello' })
    await answered('Finished after 1 user messages')
    const written = await host.conversation(SESSION)

    await host.call('plugins.setEnabled', {
      pluginKey: PI_DURABLE_PLUGIN,
      enabled: false,
      stopRunning: true
    })
    await vi.waitFor(() => expect(structuredAgentRoster.find(PI_DURABLE_AGENT)).toBeNull(), WAIT)
    expect(await host.conversation(SESSION)).toEqual(written)
    const off = await host.createChat('session-while-off', worktree, { text: 'hello' })
    expect(JSON.stringify(off)).toContain(UNSUPPORTED)
    await host.send(SESSION, 'anyone there?')
    await vi.waitFor(async () => {
      expect(await lastSubmission()).toMatchObject({
        dispatchState: 'rejected',
        rejection: { refusal: { code: UNSUPPORTED } }
      })
    }, WAIT)

    await host.call('plugins.setEnabled', { pluginKey: PI_DURABLE_PLUGIN, enabled: true })
    await vi.waitFor(
      () => expect(structuredAgentRoster.find(PI_DURABLE_AGENT)).not.toBeNull(),
      WAIT
    )
    await host.send(SESSION, 'back again')
    await answered('Finished after 2 user messages')
  }, 90_000)

  it('keeps old chats readable after it is removed and the host restarts', async () => {
    await openHost()
    const { worktree } = host.folderWorkspace()
    host.startPlugins()
    await host.approve()
    await host.createChat(SESSION, worktree, { text: 'hello' })
    await answered('Finished after 1 user messages')
    const written = await host.conversation(SESSION)
    await host.quit()

    host.store.updateSettings({ devPluginPaths: [] })
    rmSync(host.plugin, { recursive: true })
    host.startPlugins()
    await host.runtime.ensureStructuredAgentSessionHost()
    await host.chatHost().restoreReadableSessions()
    expect(await host.conversation(SESSION)).toEqual(written)
    await host.send(SESSION, 'anyone there?')
    await vi.waitFor(async () => {
      expect(await lastSubmission()).toMatchObject({ dispatchState: 'rejected' })
    }, WAIT)
  }, 90_000)

  it('says a chat whose saved session is gone cannot go on, instead of starting it over', async () => {
    await openHost()
    host.startPlugins()
    await host.approve()
    await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'hello' })
    await answered('Finished after 1 user messages')
    await host.call('agentSession.close', { sessionId: SESSION })
    rmSync(host.conversationFolder(SESSION), { recursive: true })

    await host.send(SESSION, 'still there?')
    await vi.waitFor(async () => {
      expect(await lastSubmission()).toMatchObject({
        dispatchState: 'rejected',
        rejection: {
          detail: { text: expect.stringContaining('saved session for this chat is missing') }
        }
      })
    }, WAIT)
  }, 90_000)
})

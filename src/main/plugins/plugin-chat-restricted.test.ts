import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { restrictedChatProblem } from './plugin-chat-isolation'
import {
  budgets,
  costs,
  dispatch,
  expectRefusedStart,
  installPluginChatRig,
  owner,
  plugin,
  restart,
  rest,
  rig,
  running,
  start,
  turn,
  write,
  CHAT
} from './plugin-chat-test-rig'

installPluginChatRig()

const isolation = 'no-personal-settings'
const metered = { costMicros: 1_000_000, activeMs: 60_000 }

describe('a restricted chat', () => {
  it.each([
    { name: 'no limits at all', limits: undefined },
    { name: 'a time limit only', limits: { activeMs: 60_000 } }
  ])('refuses a write chat with $name, before anything starts', async ({ limits }) => {
    expect(await start({ isolation, limits })).toMatchObject({
      status: 'refused',
      code: 'limit_unsupported'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a restricted chat named for another host, and never starts it here', async () => {
    expect(await start({ isolation, limits: metered, hostId: 'peer-host' })).toMatchObject({
      status: 'refused',
      code: 'peer_offline'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses its own folder and another host by name, before Git is even asked', async () => {
    const workspacePath = join(rig.root, 'elsewhere')
    await expect(
      restrictedChatProblem({
        selector: 'id:folder:notes',
        costMicros: 1_000_000,
        workspacePath
      })
    ).resolves.toMatchObject({ code: 'access_unsupported' })
    await expect(
      restrictedChatProblem({ hostId: 'peer-host', selector: 'id:w', costMicros: 1, workspacePath })
    ).resolves.toMatchObject({ code: 'peer_offline' })
    await expect(
      restrictedChatProblem({ selector: 'id:w', costMicros: 1, workspacePath })
    ).resolves.toBeNull()
  })

  it('refuses a linked worktree of another repository, whose Git writes would leave the copy', async () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, stdio: 'pipe' })
    const repo = join(rig.root, 'main-repo')
    const workspace = join(rig.root, 'workspace')
    mkdirSync(repo, { recursive: true })
    git(repo, 'init', '--quiet')
    git(repo, 'config', 'user.name', 'Ada')
    git(repo, 'config', 'user.email', 'ada@example.com')
    git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'First')
    git(repo, 'worktree', 'add', '--quiet', workspace)

    expect(await start({ isolation, limits: metered })).toMatchObject({
      status: 'refused',
      code: 'access_unsupported'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('keeps its restricted bounds across a restart, and answers a repeat only for the same spec', async () => {
    const sessionId = await running(metered, { isolation })
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({
      isIsolated: true,
      restricted: true,
      costMicros: 1_000_000
    })

    await restart()

    expect(await start({ isolation, limits: metered })).toMatchObject({
      status: 'started',
      sessionId
    })
    expect(await start({ isolation, limits: { ...metered, costMicros: 2_000_000 } })).toMatchObject(
      { status: 'refused', code: 'operation_reused' }
    )
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it('meters each process by what is left, and starts nothing once the budget is spent between polls', async () => {
    const sessionId = await running(metered, { isolation })
    await turn(sessionId, 'turn-1', costs(0.6))
    await rest(sessionId)
    await write(sessionId, 'Go on')
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, 0.4])
  })

  it('starts nothing after the spend passes the cap, even though nobody stopped the reply', async () => {
    const sessionId = await running(metered, { isolation })
    await turn(sessionId, 'turn-1', costs(1.1))

    await expectRefusedStart(sessionId, 'Go on')

    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
  })

  it('is stopped and not forgotten when the grant is lost while it starts', async () => {
    const losesAccess = dispatch(
      'sessions.startChat',
      { ...CHAT, isolation, limits: metered },
      plugin(),
      {
        check: () => {
          if (rig.store.listRecords().length > 0) {
            throw new Error('scope_denied')
          }
        }
      }
    )
    await expect(losesAccess).rejects.toThrow('scope_denied')

    await restart()

    const operation = {
      pluginKey: 'lab.evaluations',
      projectKey: 'project:a',
      operationId: CHAT.operationId
    }
    expect(await owner.receipts?.read(operation)).toEqual({ state: 'stopped' })
  })
})

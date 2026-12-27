import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readAgentSessionLaunchBounds } from '../../shared/agent-session-launch-bounds'
import { sessionStartChatResult } from '../../shared/plugins/session-chats'
import { limitedAgentSessionDispatchRefusal } from '../native-chat/agent-session-wire/structured-agent-session-limits'
import { restrictedChatProblem } from './plugin-chat-isolation'
import {
  budgets,
  costs,
  dispatch,
  expectRefusedStart,
  installPluginChatRig,
  owner,
  plugin,
  read,
  restart,
  rest,
  rig,
  running,
  turn,
  write,
  CHAT
} from './plugin-chat-test-rig'

installPluginChatRig()

const isolation = 'no-personal-settings'
const METERED = { costMicros: 1_000_000, activeMs: 60_000 }
const FOLDER_ID = 'lab.evaluations:folder:trial'

function makeFolder(): void {
  mkdirSync(join(rig.root, 'plugin-workspaces', 'lab.evaluations', 'trial'), { recursive: true })
}

const restrictedPlugin = () => plugin(['sessions.chats', 'sessions.limits', 'sessions.restricted'])

async function startRestricted(overrides: object = {}) {
  return sessionStartChatResult.parse(
    await dispatch(
      'sessions.startChat',
      { ...CHAT, access: 'restricted', limits: METERED, ...overrides },
      restrictedPlugin()
    )
  )
}

async function runningRestricted(): Promise<string> {
  makeFolder()
  const result = await startRestricted({ workspaceId: FOLDER_ID })
  if (result.status !== 'started') {
    throw new Error(result.reason)
  }
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalled())
  return result.sessionId
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

function initRepoAtWorkspace(): string {
  const workspace = join(rig.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  git(workspace, 'init', '--quiet')
  git(workspace, 'config', 'user.name', 'Ada')
  git(workspace, 'config', 'user.email', 'ada@example.com')
  git(workspace, 'commit', '--quiet', '--allow-empty', '-m', 'First')
  return workspace
}

describe('a legacy isolated chat', () => {
  it('keeps its old admission: no cost limit needed, and no limits to tell', async () => {
    const sessionId = await running(undefined, { isolation })
    expect((await read(sessionId)).limits).toBeNull()
  })

  it('refuses a folder that is not there, and starts nothing', async () => {
    expect(
      await dispatch('sessions.startChat', {
        ...CHAT,
        workspaceId: FOLDER_ID,
        isolation
      })
    ).toMatchObject({ status: 'refused', code: 'workspace_not_found' })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })
})

describe('a restricted chat', () => {
  it('refuses without a cost limit for the agent process to be metered by, and starts nothing', async () => {
    makeFolder()
    expect(
      await startRestricted({ workspaceId: FOLDER_ID, limits: { activeMs: 60_000 } })
    ).toMatchObject({ status: 'refused', code: 'limit_unsupported' })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a chat named for another host, and never starts it here', async () => {
    makeFolder()
    expect(await startRestricted({ workspaceId: FOLDER_ID, hostId: 'peer-host' })).toMatchObject({
      status: 'refused',
      code: 'peer_offline'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a real repository of their own, however self-contained its Git data is', async () => {
    initRepoAtWorkspace()
    expect(await startRestricted()).toMatchObject({
      status: 'refused',
      code: 'access_unsupported'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a linked worktree of another repository', async () => {
    const repo = join(rig.root, 'main-repo')
    mkdirSync(repo, { recursive: true })
    git(repo, 'init', '--quiet')
    git(repo, 'config', 'user.name', 'Ada')
    git(repo, 'config', 'user.email', 'ada@example.com')
    git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'First')
    git(repo, 'worktree', 'add', '--quiet', join(rig.root, 'workspace'))

    expect(await startRestricted()).toMatchObject({
      status: 'refused',
      code: 'access_unsupported'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a disposable folder that was linked out of the host folder root', async () => {
    const outside = join(rig.root, 'outside')
    mkdirSync(outside, { recursive: true })
    mkdirSync(join(rig.root, 'plugin-workspaces', 'lab.evaluations'), { recursive: true })
    symlinkSync(outside, join(rig.root, 'plugin-workspaces', 'lab.evaluations', 'trial'))

    expect(await startRestricted({ workspaceId: FOLDER_ID })).toMatchObject({
      status: 'refused',
      code: 'workspace_not_found'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a folder linked to its sibling under the same plugin root', async () => {
    const root = join(rig.root, 'plugin-workspaces', 'lab.evaluations')
    mkdirSync(join(root, 'other'), { recursive: true })
    symlinkSync(join(root, 'other'), join(root, 'trial'))

    expect(await startRestricted({ workspaceId: FOLDER_ID })).toMatchObject({
      status: 'refused',
      code: 'workspace_not_found'
    })
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses a project the plugin was not granted, before anything starts', async () => {
    makeFolder()
    await expect(
      dispatch(
        'sessions.startChat',
        {
          ...CHAT,
          projectKey: 'project:b',
          workspaceId: FOLDER_ID,
          access: 'restricted',
          limits: METERED
        },
        restrictedPlugin()
      )
    ).rejects.toThrow('scope_denied')
    expect(rig.store.listRecords()).toEqual([])
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('fails closed on a missing folder, a wrong workspace kind and an unresolvable path', async () => {
    await expect(
      restrictedChatProblem({
        workspaceKind: 'plugin-folder',
        costMicros: 1_000_000,
        workspacePath: undefined
      })
    ).resolves.toMatchObject({ code: 'access_unsupported' })
    await expect(
      restrictedChatProblem({
        workspaceKind: 'worktree',
        costMicros: 1_000_000,
        workspacePath: rig.root
      })
    ).resolves.toMatchObject({ code: 'access_unsupported' })
    await expect(
      restrictedChatProblem({
        workspaceKind: 'plugin-folder',
        costMicros: 1_000_000,
        workspacePath: join(rig.root, 'does-not-exist')
      })
    ).resolves.toMatchObject({ code: 'access_unsupported' })
    await expect(
      restrictedChatProblem({
        workspaceKind: 'plugin-folder',
        costMicros: 1_000_000,
        workspacePath: rig.root
      })
    ).resolves.toBeNull()
  })

  it('keeps its restricted bounds across a restart, and answers a repeat only for the same spec', async () => {
    const sessionId = await runningRestricted()
    expect(rig.store.getRecord(sessionId)?.launchBounds).toMatchObject({
      isIsolated: true,
      access: 'restricted',
      disposablePath: realpathSync(join(rig.root, 'plugin-workspaces', 'lab.evaluations', 'trial')),
      costMicros: 1_000_000
    })

    await restart()

    expect(await startRestricted({ workspaceId: FOLDER_ID })).toMatchObject({
      status: 'started',
      sessionId
    })
    expect(
      await startRestricted({
        workspaceId: FOLDER_ID,
        limits: { ...METERED, costMicros: 2_000_000 }
      })
    ).toMatchObject({ status: 'refused', code: 'operation_reused' })
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it('meters each process by what is left', async () => {
    const sessionId = await runningRestricted()
    await turn(sessionId, 'turn-1', costs(0.6))
    await rest(sessionId)
    await write(sessionId, 'Go on')
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, 0.4])
  })

  it('starts nothing after the spend passes the cap, even while its agent is still connected', async () => {
    const sessionId = await runningRestricted()
    await turn(sessionId, 'turn-1', costs(1.1))
    const dispatches = rig.adapter.dispatch.mock.calls.length
    await expectRefusedStart(sessionId, 'Go on')
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(dispatches)
  })

  it('starts nothing after the spend passes the cap between polls, once its agent has ended', async () => {
    const sessionId = await runningRestricted()
    await turn(sessionId, 'turn-1', costs(1.1))
    await rest(sessionId)
    await expectRefusedStart(sessionId, 'Go on')
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
  })

  it('forwards nothing to a live agent whose tools were revoked', async () => {
    const sessionId = await runningRestricted()
    await rig.store.transitionHandoff(sessionId, (record) => {
      const bounds = readAgentSessionLaunchBounds(record)
      return bounds !== null && bounds !== 'unreadable'
        ? {
            ...record,
            launchBounds: {
              ...bounds,
              toolsProblem: 'This chat was offered a tool it may not use.'
            }
          }
        : record
    })
    const dispatches = rig.adapter.dispatch.mock.calls.length

    await write(sessionId, 'Go on')

    await vi.waitFor(async () => {
      const { submissions } = await rig.host.journalSnapshot(sessionId)
      expect(submissions.at(-1)).toMatchObject({
        dispatchState: 'rejected',
        rejection: { kind: 'extraToolsOffered' }
      })
    })
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(dispatches)
  })

  it('refuses dispatch for unreadable bounds and a missing record, and only those', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the allowance reads only journal items and submissions.
    const journal = { snapshot: () => ({ items: [] }), submissions: () => [] } as never
    expect(limitedAgentSessionDispatchRefusal(null, journal, 'm1')?.reason).toBe('chatLimitReached')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unreadable bounds on purpose.
    const unreadable = { launchBounds: { v: 99 } } as never
    expect(limitedAgentSessionDispatchRefusal(unreadable, journal, 'm1')?.reason).toBe(
      'chatLimitReached'
    )
    expect(limitedAgentSessionDispatchRefusal({}, journal, 'm1')).toBeNull()
    expect(
      limitedAgentSessionDispatchRefusal(
        {
          launchBounds: {
            v: 1,
            isIsolated: true,
            access: 'restricted',
            disposablePath: '/elsewhere',
            costMicros: 1_000_000
          }
        },
        journal,
        'm1'
      )
    ).toBeNull()
  })

  it('is stopped and not forgotten when the grant is lost while it starts', async () => {
    makeFolder()
    const losesAccess = dispatch(
      'sessions.startChat',
      { ...CHAT, workspaceId: FOLDER_ID, access: 'restricted', limits: METERED },
      restrictedPlugin(),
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

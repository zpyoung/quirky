import './rpc/unused-default-rpc-methods.test-fixture'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../shared/constants'
import { isAgentLaunchResult } from '../../shared/agent-launch-intent'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import { quotePosixShell } from '../../shared/shell-argument-quoting'
import { parsePaneKey } from '../../shared/stable-pane-id'
import { LocalPtyProvider } from '../providers/local-pty-provider'
import { partialRuntimeStore } from './construction/test-context/runtime-store-partial-fixture'
import { QuirkyRuntimeService } from './quirky-runtime'
import { RpcDispatcher } from './rpc/dispatcher'
import { AGENT_LAUNCH_METHODS } from './rpc/methods/agent-launch'
import { TERMINAL_LIFECYCLE_METHODS } from './rpc/methods/terminal/terminal-lifecycle-methods'
import { TERMINAL_QUERY_METHODS } from './rpc/methods/terminal/terminal-query-methods'
import type { TerminalHandleRecord } from './runtime-terminal-contracts'

const WORKSPACE_ID = 'folder:handle-continuity'
const rpcMethods = [
  ...AGENT_LAUNCH_METHODS,
  ...TERMINAL_QUERY_METHODS,
  ...TERMINAL_LIFECYCLE_METHODS
]

class LaunchRuntime extends QuirkyRuntimeService {
  detachPaneKeepingHandleRecord(handle: string): TerminalHandleRecord {
    const prior = this.handles.get(handle)
    if (!prior || prior.tabId.startsWith('pty:')) {
      throw new Error('Expected the launch handle to have been adopted by its pane')
    }
    this.syncWindowGraph(1, { tabs: [], leaves: [] })
    // Recreate just the stale record left across the list/read race, not the process or its output.
    this.handles.set(handle, prior)
    return prior
  }

  setDetachedHandleRecord(record: TerminalHandleRecord): void {
    this.handles.set(record.handle, record)
  }

  isWaiting(ptyId: string, condition: 'tui-idle' | 'exit'): boolean {
    return this.terminalWaiters.forPty(ptyId).some((waiter) => waiter.condition === condition)
  }
}

function makeRuntime(directory: string, inertCommand: string) {
  const workspace: FolderWorkspace = {
    id: 'handle-continuity',
    projectGroupId: 'fixture-project',
    name: 'Launch fixture',
    folderPath: directory,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  let session = getDefaultWorkspaceSession()
  const runtime = new LaunchRuntime(
    partialRuntimeStore({
      getFolderWorkspaces: () => [workspace],
      getWorkspaceSession: () => session,
      setWorkspaceSession: (next) => {
        session = next
      },
      getSettings: () => ({ workspaceDir: directory, agentCmdOverrides: { omp: inertCommand } })
    })
  )
  runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
  const dispatcher = new RpcDispatcher({ runtime, methods: rpcMethods })
  const call = (method: string, params: unknown) =>
    dispatcher.dispatch({
      id: randomUUID(),
      authToken: 'fixture',
      method,
      params
    })
  return { runtime, call }
}

it('observes the exact launched process after its pane disappears, without following another owner or generation', async ({
  onTestFinished
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-launch-handle-'))
  const release = join(directory, 'publish-result')
  const script = join(directory, 'inert-omp.cjs')
  const command = `${quotePosixShell(process.execPath)} ${quotePosixShell(script)}`
  const owner = makeRuntime(directory, command)
  const otherOwner = makeRuntime(directory, command)
  const { runtime, call } = owner
  const spawned: string[] = []
  const provider = new LocalPtyProvider({
    getDefaultShell: () => '/bin/bash',
    isHistoryEnabled: () => false,
    onSpawned: (id, generation) => runtime.onPtySpawned(id, generation),
    onData: (...args) => runtime.onPtyData(...args),
    onExit: (id, code, incarnationId, cause) =>
      runtime.onPtyExit(id, code, incarnationId, { cause, providerExitObserved: true })
  })
  onTestFinished(async () => {
    try {
      await Promise.all(spawned.map((id) => provider.shutdown(id, { immediate: true })))
    } finally {
      runtime.unregisterAgentMentionTerminalSource()
      otherOwner.runtime.unregisterAgentMentionTerminalSource()
      await rm(directory, { recursive: true, force: true })
    }
  })
  await writeFile(
    script,
    String.raw`
    const { existsSync, watch } = require('node:fs')
    const ready = ${JSON.stringify(release)}
    let reported = false
    watch(__dirname, () => {
      if (reported || !existsSync(ready)) return
      reported = true
      process.stdout.write('fixture worker result\n\x1b]7501;state=done:app=omp\x07\x1b]0;✳ Task complete\x07')
    })
    process.stdout.write('\x1b]7501;state=working:app=omp\x07\x1b]0;⠋ Working on task\x07fixture worker started\n')
  `
  )
  runtime.setPtyController({
    spawn: async ({
      cols,
      rows,
      cwd,
      worktreeId,
      preAllocatedHandle,
      launchAgent,
      command: startup
    }) => {
      if (spawned.length !== 0 || launchAgent !== 'omp' || startup !== command) {
        throw new Error('Unexpected fixture launch command or duplicate spawn')
      }
      const pty = await provider.spawn({
        cols,
        rows,
        cwd,
        worktreeId,
        launchAgent,
        command: startup,
        commandDelivery: 'provider',
        env: { QUIRKY_TERMINAL_HANDLE: preAllocatedHandle ?? '' }
      })
      spawned.push(pty.id)
      return { id: pty.id, pid: pty.pid, incarnationId: pty.incarnationId }
    },
    listProcesses: () => provider.listProcesses(),
    hasPty: (id) => provider.hasPty(id),
    getForegroundProcess: (id) => provider.getForegroundProcess(id),
    write: () => {
      throw new Error('The observation fixture must never submit input')
    },
    kill: () => false
  })

  const launch = await call('agent.launch', {
    agent: 'omp',
    surface: 'terminal',
    presentation: 'background',
    target: { kind: 'existing', worktree: `id:${WORKSPACE_ID}` }
  })
  expect(launch).toMatchObject({ ok: true, result: { outcome: { kind: 'terminal' } } })
  if (
    !launch.ok ||
    !isAgentLaunchResult(launch.result) ||
    launch.result.outcome.kind !== 'terminal'
  ) {
    throw new Error('Expected a terminal launch receipt')
  }
  const { outcome } = launch.result
  const { handle } = outcome
  const pane = parsePaneKey(outcome.paneKey ?? '')
  const ptyId = spawned[0]
  if (!pane || !ptyId) {
    throw new Error('Expected one real local PTY and a pane')
  }
  const { tabId, leafId } = pane
  runtime.syncWindowGraph(1, {
    tabs: [
      { tabId, worktreeId: WORKSPACE_ID, title: 'OMP fixture', activeLeafId: leafId, layout: null }
    ],
    leaves: [{ tabId, leafId, worktreeId: WORKSPACE_ID, paneRuntimeId: 1, ptyId, paneTitle: null }]
  })
  const list = () =>
    call('terminal.list', { worktree: `id:${WORKSPACE_ID}`, includePreview: false })
  const read = () => call('terminal.read', { terminal: handle, limit: 18 })
  const wait = (condition: 'tui-idle' | 'exit' = 'tui-idle') =>
    call('terminal.wait', { terminal: handle, for: condition, timeoutMs: 6_000 })
  const stale = { ok: false, error: { code: 'terminal_handle_stale' } }
  expect(await list()).toMatchObject({
    ok: true,
    result: { terminals: [{ handle, tabId, ptyId }] }
  })
  await expect.poll(read).toMatchObject({
    ok: true,
    result: { terminal: { tail: expect.arrayContaining(['fixture worker started']) } }
  })

  const paneRecord = runtime.detachPaneKeepingHandleRecord(handle)
  expect(await list()).toMatchObject({
    ok: true,
    result: {
      terminals: [
        {
          handle,
          ptyId,
          tabId: `pty:${ptyId}`,
          leafId: `pty:${ptyId}`,
          writable: true,
          connected: true
        }
      ]
    }
  })
  expect(runtime.resolveLiveLeafForHandle(handle)).toBeNull()
  await expect(
    otherOwner.call('terminal.read', { terminal: handle, limit: 18 })
  ).resolves.toMatchObject(stale)
  await expect(
    otherOwner.call('terminal.wait', { terminal: handle, for: 'tui-idle', timeoutMs: 100 })
  ).resolves.toMatchObject(stale)
  runtime.setDetachedHandleRecord({ ...paneRecord, ptyIncarnationId: null })
  await expect(read()).resolves.toMatchObject(stale)
  await expect(wait()).resolves.toMatchObject(stale)
  runtime.setDetachedHandleRecord(paneRecord)

  const waiting = wait()
  await expect.poll(() => runtime.isWaiting(ptyId, 'tui-idle')).toBe(true)
  await writeFile(release, '')
  await expect(waiting).resolves.toMatchObject({
    ok: true,
    result: { wait: { handle, condition: 'tui-idle', satisfied: true, status: 'running' } }
  })
  await expect(read()).resolves.toMatchObject({
    ok: true,
    result: {
      terminal: {
        handle,
        status: 'running',
        tail: expect.arrayContaining(['fixture worker result'])
      }
    }
  })

  const pendingExit = wait('exit')
  await expect.poll(() => runtime.isWaiting(ptyId, 'exit')).toBe(true)
  runtime.onPtySpawned(ptyId, randomUUID())
  await expect(pendingExit).resolves.toMatchObject(stale)
  await expect(read()).resolves.toMatchObject(stale)
  await expect(wait()).resolves.toMatchObject(stale)
}, 20_000)

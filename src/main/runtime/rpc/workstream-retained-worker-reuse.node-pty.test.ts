import './unused-default-rpc-methods.test-fixture'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, type IPty } from 'node-pty'
import { expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/protocol-version'
import {
  createPtyForegroundProcessTracker,
  type PtyForegroundProcessTracker
} from '../../daemon/pty-subprocess/foreground-process-tracker'
import { Store } from '../../persistence/loading-store/store'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import type { PtyProcessInfo } from '../../providers/pty-process-info'
import { OrchestrationDb } from '../orchestration/db'
import { getWorkerTerminalAutoReleaseScheduler } from '../orchestration/worker-terminal-auto-release-scheduler'
import { QuirkyRuntimeService } from '../quirky-runtime'
import type { RuntimePtyController } from '../runtime-pty-controller-contract'
import type { RpcResponse } from './core'
import { RpcDispatcher } from './dispatcher'
import { ORCHESTRATION_METHODS } from './methods/orchestration'

// Only accepts a bracketed paste followed by Enter; never interprets a brief as a command.
const INERT_COMPOSER = String.raw`
  const ready = '\x1b[?2004h\x1b]7501;state=done\x07'
  process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  process.stdout.write(ready)
  let pending = ''
  process.stdin.on('data', chunk => {
    pending += chunk
    const frame = /\x1b\[200~([\s\S]*?)\x1b\[201~\r/.exec(pending)
    if (!frame) return
    pending = pending.slice(frame.index + frame[0].length)
    const tag = frame[1].match(/fixture brief [a-z]+|A follow-up from your coordinator/)?.[0]
    if (tag) process.stdout.write('Received ' + tag + '\r\n' + ready)
  })
`

type OwnedPty = {
  proc: IPty
  inventory: PtyProcessInfo
  tracker: PtyForegroundProcessTracker
  closed: Promise<void>
  output: string
  promptWrites: number
}

function ownPtys(runtime: QuirkyRuntimeService, directory: string) {
  // The recognized executable name points to this runner's Node binary, never a provider.
  const executable = join(directory, 'gemini')
  symlinkSync(process.execPath, executable)
  const ptys = new Map<string, OwnedPty>()
  let unavailable: string | undefined
  const controller: RuntimePtyController = {
    spawn: async ({ launchAgent, cols, rows, worktreeId, preAllocatedHandle, tabId, leafId }) => {
      if (launchAgent !== undefined && launchAgent !== 'gemini') {
        throw new Error(`Unexpected fixture launch: ${launchAgent}`)
      }
      const id = randomUUID()
      const incarnationId = randomUUID()
      // Keep the shell as the process-group leader so a cheap name read can see bash while the
      // production fresh scan sees the inert composer in the real foreground group.
      const proc = spawn(
        '/bin/bash',
        [
          '--noprofile',
          '--norc',
          '-c',
          '"$1" -e "$2"; exit $?',
          'fixture',
          executable,
          INERT_COMPOSER
        ],
        {
          cwd: directory,
          cols,
          rows,
          env: { PATH: '/usr/bin:/bin', HOME: directory, TERM: 'xterm-256color' }
        }
      )
      const exit = Promise.withResolvers<void>()
      const tracker = createPtyForegroundProcessTracker({
        process: proc,
        shellPath: '/bin/bash',
        cwd: directory,
        sessionId: id,
        startupAgentRecognition: null,
        isDead: () => !ptys.has(id)
      })
      const owner: OwnedPty = {
        proc,
        inventory: {
          id,
          incarnationId,
          rootProcessId: proc.pid,
          cwd: directory,
          title: 'Fixture',
          worktreeId,
          paneKey: `${tabId}:${leafId}`,
          terminalHandle: preAllocatedHandle
        },
        tracker,
        closed: exit.promise,
        output: '',
        promptWrites: 0
      }
      ptys.set(id, owner)
      proc.onData((data) => {
        owner.output += data
        runtime.onPtyData(id, data, Date.now())
      })
      proc.onExit(({ exitCode }) => {
        ptys.delete(id)
        tracker.markDead()
        runtime.onPtyExit(id, exitCode, undefined, { providerExitObserved: true })
        exit.resolve()
      })
      return { id, incarnationId, pid: proc.pid }
    },
    write: (id, data) => {
      const owner = ptys.get(id)
      if (!owner) return false
      if (data.startsWith('\x1b[200~')) {
        owner.promptWrites += 1
      }
      owner.proc.write(data)
      return true
    },
    kill: (id) => {
      const owner = ptys.get(id)
      if (!owner || id === unavailable) return false
      owner.proc.kill()
      return true
    },
    stopAndWait: async (id) => {
      const owner = ptys.get(id)
      if (!owner) return true
      if (!controller.kill(id)) return false
      await owner.closed
      return true
    },
    getForegroundProcess: async (id) =>
      id === unavailable
        ? null
        : (ptys.get(id)?.tracker.getForegroundProcess({ rawFallback: true }) ?? null),
    confirmForegroundProcess: async (id) =>
      id === unavailable ? null : (ptys.get(id)?.tracker.confirmForegroundProcess() ?? null),
    probePtyLiveness: async (id) => (id === unavailable ? null : ptys.has(id)),
    listProcesses: async () => {
      if (unavailable) throw new Error('Fixture inventory unavailable')
      return [...ptys.values()].map(({ inventory }) => inventory)
    }
  }
  runtime.setPtyController(controller)
  return {
    get(handle: string) {
      const owner = [...ptys.values()].find(({ inventory }) => inventory.terminalHandle === handle)
      if (!owner) throw new Error(`No live fixture PTY for ${handle}`)
      return owner
    },
    denyEvidence(id: string | undefined) {
      unavailable = id
    },
    async close() {
      unavailable = undefined
      await Promise.all([...ptys.keys()].map((id) => controller.stopAndWait?.(id)))
    }
  }
}

function readyDispatchId(receipt: RpcResponse): string {
  expect(receipt).toMatchObject({ ok: true, result: { state: 'ready' } })
  const result = receipt.ok ? receipt.result : null
  if (
    !result ||
    typeof result !== 'object' ||
    !('dispatchId' in result) ||
    typeof result.dispatchId !== 'string'
  ) {
    throw new Error('No supervised dispatch in the worker-start receipt')
  }
  return result.dispatchId
}

async function exerciseReuse(scenario: 'retained' | 'auto-release' | 'exited') {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-retained-reuse-'))
  const authority = new ProfileStateSqliteAuthority(
    join(directory, 'profile.sqlite'),
    'reuse-fixture'
  )
  const store = new Store({
    dataFile: join(directory, 'profile.json'),
    profileStateAuthority: authority
  })
  const group = store.createProjectGroup({
    name: 'Fixture',
    parentPath: directory,
    createdFrom: 'folder-scan'
  })
  const current = folderWorkspaceKey(store.createFolderWorkspace({ projectGroupId: group.id }).id)
  const other = folderWorkspaceKey(store.createFolderWorkspace({ projectGroupId: group.id }).id)
  const db = new OrchestrationDb(':memory:')
  const runtime = new QuirkyRuntimeService(store)
  runtime.setOrchestrationDb(db)
  const scheduler = getWorkerTerminalAutoReleaseScheduler(runtime)
  const ptys = ownPtys(runtime, directory)
  const rpc = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  function call(method: string, params: Record<string, unknown>) {
    return rpc.dispatch({
      method: `orchestration.${method}`,
      params,
      authToken: 'fixture',
      id: randomUUID(),
      orchestrationRequestId: randomUUID(),
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
    })
  }
  try {
    const coordinator = await runtime.createTerminal(current, { surfaceOwner: false })
    if (!coordinator.paneKey) throw new Error('No stable coordinator pane')
    const run = db.createRun({
      objective: 'Retained terminal reuse',
      coordinatorHandle: coordinator.handle,
      coordinatorPaneKey: coordinator.paneKey
    })
    const task = (tag: string) => db.createTask({ runId: run.id, spec: `fixture brief ${tag}` })
    const start = (taskId: string, placement: Record<string, unknown>) =>
      call('workerStart', {
        from: coordinator.handle,
        task: taskId,
        timeoutMs: 5_000,
        ...placement
      })
    const first = task('first')
    const created = await start(first.id, {
      agent: 'gemini',
      ...(scenario === 'auto-release' ? {} : { keepOpen: true })
    })
    const firstDispatch = db.getDispatchContextById(readyDispatchId(created))
    const handle = firstDispatch?.assignee_handle
    if (!firstDispatch || !handle) throw new Error('No supervised first attachment')
    const owner = ptys.get(handle)
    const incarnation = runtime.getTerminalProcessIncarnation(handle)
    expect(incarnation).toBe(`${owner.inventory.id}:${owner.inventory.incarnationId}`)
    if (!incarnation) throw new Error('No worker process incarnation')
    expect(firstDispatch.host_scope).toBe(JSON.stringify({ kind: 'local', hostId: 'local' }))
    await vi.waitFor(() => expect(owner.output).toContain('Received fixture brief first'))
    const complete = (taskId: string, dispatchId: string) =>
      call('send', {
        from: handle,
        to: coordinator.handle,
        type: 'worker_done',
        subject: 'Inert process read the brief',
        payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
      })
    expect(await complete(first.id, firstDispatch.id)).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'completed', dispatchId: firstDispatch.id } }
    })
    expect(db.getTask(first.id)?.status).toBe('completed')
    const followUp = (from = coordinator.handle) =>
      call('send', {
        from,
        to: `dispatch:${firstDispatch.id}`,
        type: 'dispatch',
        subject: 'Second brief',
        body: 'Perform the second inert fixture task'
      })

    if (scenario === 'auto-release') {
      const deadline = db.getLiveWorkerTerminalAutoReleaseAt(firstDispatch.id)
      if (!deadline) throw new Error('Default worker did not arm its release')
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(deadline) + 1)
      try {
        await scheduler.releaseDue()
      } finally {
        now.mockRestore()
      }
      expect(db.getWorkerTerminalResourceByOwner(firstDispatch.id)).toMatchObject({
        release_state: 'released'
      })
    } else if (scenario === 'exited') {
      owner.proc.kill()
      await owner.closed
    }
    if (scenario !== 'retained') {
      expect(await followUp()).toMatchObject({
        ok: false,
        error: { code: 'dispatch_inactive', data: { effectsApplied: false } }
      })
      expect(owner.output).not.toContain('Received A follow-up from your coordinator')
      return
    }

    expect(await call('workerShow', { dispatch: firstDispatch.id })).toMatchObject({
      ok: true,
      result: {
        keptOpen: true,
        autoReleaseAt: null,
        terminal: { handle },
        observation: { status: 'live', exactWorker: true }
      }
    })
    expect(owner.output).not.toContain('\x1b]0;')
    const wrong = task('wrong')
    expect(await start(wrong.id, { terminal: handle, worktree: other })).toMatchObject({
      ok: false,
      error: { code: 'terminal_worktree_mismatch' }
    })
    expect(db.getTask(wrong.id)?.status).toBe('ready')
    const outsider = await runtime.createTerminal(other, { surfaceOwner: false })
    expect(await followUp(outsider.handle)).toMatchObject({
      ok: false,
      error: { code: 'consumer_fenced' }
    })
    const firstResource = db.getWorkerTerminalResourceByOwner(firstDispatch.id)
    const promptWrites = owner.promptWrites
    ptys.denyEvidence(owner.inventory.id)
    try {
      await expect(
        runtime.inspectTerminalProcessIncarnationLiveness(incarnation, firstDispatch.host_scope)
      ).resolves.toBe('unverifiable')
      const refused = await followUp()
      expect(refused.ok).toBe(false)
      if (!refused.ok) {
        expect(['agent_unconfigured', 'dispatch_inactive']).toContain(refused.error.code)
      }
    } finally {
      ptys.denyEvidence(undefined)
    }
    expect(owner.promptWrites).toBe(promptWrites)
    expect(db.getWorkerTerminalResourceByOwner(firstDispatch.id)).toEqual(firstResource)
    await expect(runtime.isTerminalRunningAgent(handle)).resolves.toBe(false)

    const receipt = await followUp()
    expect(receipt).toMatchObject({ ok: true })
    const result = receipt.ok ? receipt.result : null
    if (
      !result ||
      typeof result !== 'object' ||
      !('followUpDispatchId' in result) ||
      typeof result.followUpDispatchId !== 'string'
    ) {
      throw new Error('No supervised follow-up in the send receipt')
    }
    const second = db.getDispatchContextById(result.followUpDispatchId)
    expect(second).toMatchObject({
      assignee_handle: handle,
      assignee_pane_key: firstDispatch.assignee_pane_key,
      process_incarnation: incarnation,
      host_scope: firstDispatch.host_scope
    })
    if (!second) throw new Error('No supervised second attachment')
    expect(second.id).not.toBe(firstDispatch.id)
    expect(db.getWorkerDispatch(second.id)?.state).toBe('ready')
    expect(db.getWorkerTerminalResourceByOwner(second.id)).toMatchObject({
      id: firstResource?.id,
      owner_dispatch_id: second.id,
      retained_reason: 'user_kept'
    })
    await vi.waitFor(() =>
      expect(owner.output).toContain('Received A follow-up from your coordinator')
    )
    const inbox = await call('check', { terminal: handle })
    expect(inbox, JSON.stringify(inbox)).toMatchObject({
      ok: true,
      result: {
        dispatchId: second.id,
        messages: [expect.objectContaining({ subject: 'Second brief' })]
      }
    })
    const third = task('third')
    expect(await start(third.id, { terminal: handle })).toMatchObject({
      ok: false,
      error: { code: 'dispatch_inactive' }
    })
    expect(db.getTask(third.id)?.status).toBe('ready')
    expect(owner.output).not.toContain('Received fixture brief third')
    expect(await complete(second.task_id, second.id)).toMatchObject({
      ok: true,
      result: { lifecycle: { action: 'completed', dispatchId: second.id } }
    })
  } finally {
    scheduler.stop()
    runtime.stopOrchestrationFederationRelay()
    await ptys.close()
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: true })
    db.close()
    authority.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

it.skipIf(process.platform === 'win32').each(['retained', 'auto-release', 'exited'] as const)(
  'reuses only a proven, idle supervised PTY owner: %s',
  exerciseReuse
)

import '../../../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { rmSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../../../daemon/daemon-pty-adapter'
import {
  createMockSubprocess,
  startDaemonAdapterHarness
} from '../../../daemon/daemon-pty-adapter-test-harness'
import { openSessions } from '../../../plugins/plugin-session-inventory'
import type { PluginSessionRuntime } from '../../../plugins/plugin-session-runtime'
import { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { OrchestrationDb } from '../../../runtime/orchestration/db'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { AGENT_SEND_WAIT_METHODS } from '../../../runtime/rpc/methods/agent-send-wait'
import { TERMINAL_METHODS } from '../../../runtime/rpc/methods/terminal'
import { makeStore } from '../../../runtime/runtime-rpc-worktree-store-fixtures'
import type { PtySpawnResult } from '../../../providers/pty-provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { attachPtyFromRuntimeController, writePtyFromRuntimeController } from './operations'

const WORKSPACE = 'repo-1::/tmp/worktree-a'
const PTY = `${WORKSPACE}@@surviving-agent`
const REQUEST = 'c3571ed1-ab49-4fa0-ad62-bd74da73a2cd'

vi.mock('../../../git/worktree', () => {
  const worktrees = [
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'prompt',
      isBare: false,
      isMainWorktree: false
    }
  ]
  return {
    listWorktrees: vi.fn().mockResolvedValue(worktrees),
    listWorktreesStrict: vi.fn().mockResolvedValue(worktrees)
  }
})

describe('background reattachment of terminal agents', () => {
  it('discovers a previous run’s agent and delivers an issue follow-up without mounting its pane', async () => {
    const subprocess = createMockSubprocess()
    const harness = await startDaemonAdapterHarness(() => subprocess)
    const adapter = new DaemonPtyAdapter(harness)
    const previousProvider = getLocalPtyProvider()
    const db = new OrchestrationDb(':memory:')
    const store = { ...makeStore(), getFolderWorkspaces: () => [] }
    // SAFETY: this fixture supplies workspace listing and display reads; terminal state is real.
    const runtime = new QuirkyRuntimeService(store as never)
    runtime.setOrchestrationDb(db)
    const attached = Promise.withResolvers<boolean>()
    const deps = { runtime, sendPtyExitToRenderer: vi.fn() }
    setLocalPtyProvider(adapter)
    runtime.setPtyController({
      attach: async (id) => {
        const result = await attachPtyFromRuntimeController(deps, id)
        attached.resolve(result)
        return result
      },
      listProcesses: () => adapter.listProcesses(),
      write: (id, data, kind) => writePtyFromRuntimeController(deps, id, data, kind),
      writeWithSettlement: (id, data, kind) =>
        writePtyFromRuntimeController(deps, id, data, kind, { waitForSettlement: true }),
      kill: () => true,
      getForegroundProcess: async () => 'codex'
    })
    vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
    const mount = vi.spyOn(runtime, 'requestRendererTerminalTabMount')
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...TERMINAL_METHODS, ...AGENT_SEND_WAIT_METHODS]
    })
    const host: PluginSessionRuntime = {
      async call(method, params) {
        const response = await dispatcher.dispatch({ id: 'rpc', authToken: 'test', method, params })
        return response.ok
          ? { ok: true, result: response.result }
          : { ok: false, code: response.error.code, message: response.error.message }
      },
      chats: async () => [],
      unservedReason: async () => null,
      paneHandle: () => null,
      isAsleep: () => false,
      renameChat: async () => {},
      stopChat: async () => {},
      launchOutcome: async () => ({ status: 'unknown' })
    }
    try {
      await harness.adapter.spawn({ cols: 80, rows: 24, sessionId: PTY, launchAgent: 'codex' })
      await harness.adapter.disconnectOnly()
      subprocess.write.mockClear()

      await runtime.listTerminals(undefined, undefined, { includeVisualLayouts: false })
      expect(await attached.promise).toBe(true)
      const sessions = await openSessions(
        host,
        // SAFETY: plugin inventory only reads workspace display metadata from this store.
        store as never,
        { worktreeIds: [WORKSPACE], folderIds: [] },
        []
      )
      expect(sessions).toHaveLength(1)
      const session = sessions[0]
      if (!session?.address) {
        throw new Error('The restored agent has no prompt address')
      }
      expect(session.row).toMatchObject({ agent: 'codex', unavailable: null })
      expect(session.address).toMatch(/^pty_agent_[a-f0-9]{64}$/)
      const terminal = runtime.resolveTerminalAgentSession(session.address)
      if (!terminal) {
        throw new Error('The restored agent address does not resolve')
      }
      expect(runtime.getOrchestrationDispatchAuthority(terminal.handle)).toMatchObject({
        launchTokenHash: null
      })

      const submitted = Promise.withResolvers<void>()
      subprocess.write.mockImplementation((data) => {
        if (data === '\r') {
          submitted.resolve()
        }
      })
      const sent = await dispatcher.dispatch({
        id: 'follow-up',
        authToken: 'test',
        method: 'agent.send',
        orchestrationRequestId: REQUEST,
        params: { id: session.address, text: 'Remember my ZIP code' }
      })
      expect(sent).toMatchObject({
        ok: true,
        result: { status: 'accepted', receipt: { kind: 'terminal' } }
      })
      await submitted.promise
      expect(subprocess.write.mock.calls.flat()).toEqual(
        expect.arrayContaining([expect.stringContaining('Remember my ZIP code'), '\r'])
      )
      expect(mount).not.toHaveBeenCalled()

      await attachPtyFromRuntimeController(deps, PTY)
      expect(runtime.resolveTerminalAgentSession(session.address)).toEqual(terminal)
      runtime.emitDaemonPtyTransientFact(PTY, { kind: 'command-finished', exitCode: 0 })
      await attachPtyFromRuntimeController(deps, PTY)
      expect(runtime.resolveTerminalAgentSession(session.address)).toBeNull()
    } finally {
      adapter.dispose()
      harness.adapter.dispose()
      await harness.server.shutdown()
      setLocalPtyProvider(previousProvider)
      db.close()
      rmSync(harness.dir, { recursive: true, force: true })
    }
  })

  it.each<{ label: string; result: PtySpawnResult }>([
    {
      label: 'missing launch identity',
      result: { id: PTY, isReattach: true, incarnationId: 'live' }
    },
    {
      label: 'a different incarnation',
      result: { id: PTY, isReattach: true, incarnationId: 'replaced', launchAgent: 'codex' }
    },
    {
      label: 'a different terminal',
      result: { id: 'other', isReattach: true, incarnationId: 'live', launchAgent: 'codex' }
    },
    {
      label: 'an exited process',
      result: {
        id: PTY,
        isReattach: true,
        incarnationId: 'live',
        launchAgent: 'codex',
        exitedBeforeSpawnReply: true
      }
    }
  ])('does not grant prompt access from $label', async ({ result }) => {
    const subprocess = createMockSubprocess()
    const harness = await startDaemonAdapterHarness(() => subprocess)
    const previousProvider = getLocalPtyProvider()
    const runtime = new QuirkyRuntimeService()
    const handle = 'term_background'
    try {
      setLocalPtyProvider(harness.adapter)
      vi.spyOn(harness.adapter, 'attach').mockResolvedValue(result)
      runtime.registerPty(PTY, WORKSPACE, null, {
        tabId: '11111111-1111-4111-8111-111111111111',
        leafId: '22222222-2222-4222-8222-222222222222',
        incarnationId: 'live',
        terminalHandle: handle
      })
      await attachPtyFromRuntimeController({ runtime, sendPtyExitToRenderer: vi.fn() }, PTY)
      const listing = await runtime.listTerminals(`id:${WORKSPACE}`, undefined, {
        includeVisualLayouts: false
      })
      expect(listing.terminals).toHaveLength(1)
      expect(listing.terminals[0]?.quirkySessionId).toBeUndefined()
      expect(subprocess.write).not.toHaveBeenCalled()
    } finally {
      harness.adapter.dispose()
      await harness.server.shutdown()
      setLocalPtyProvider(previousProvider)
      rmSync(harness.dir, { recursive: true, force: true })
    }
  })
})

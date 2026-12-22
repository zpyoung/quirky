import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookServer } from './server'
import { PANE } from './server.test-fixtures'
import {
  disposeHookRig,
  hookPoster,
  jsonl,
  startHookServer,
  tempDir
} from './server-hook-rig.test-fixture'
import { buildRuntimeMobileAgentStatus } from '../runtime/runtime-mobile-agent-status-builder'
import { getAgentResumeArgv } from '../../shared/agent-session-resume'
import type { probeAgentProcessPresence } from '../../shared/agent-process-presence-probe'

const probe = vi.hoisted(() => vi.fn<typeof probeAgentProcessPresence>(async () => 'live'))
vi.mock('../../shared/agent-process-presence-probe', () => ({ probeAgentProcessPresence: probe }))
const owner = {
  agent: 'claude',
  sessionOwner: true as const,
  process: { pid: 4001, platform: 'linux', startTime: 'birth-4001' }
}

afterEach(() => {
  disposeHookRig()
  probe.mockReset().mockResolvedValue('live')
  vi.restoreAllMocks()
})

const codex = (server: AgentHookServer, payload: Record<string, unknown>) =>
  hookPoster(server, 'codex')(payload)

/** Runs one Claude turn to completion, reported by the given process. */
async function idleClaude(
  server: AgentHookServer,
  session = 'claude-parent',
  prompt = 'Foreground task',
  agentProcess: Record<string, unknown> = owner.process
): Promise<void> {
  const post = hookPoster(
    server,
    'claude',
    { session_id: session, prompt },
    { agentProcess: JSON.stringify(agentProcess) }
  )
  await post({ hook_event_name: 'UserPromptSubmit' })
  await post({ hook_event_name: 'Stop' })
}

const idleLinuxClaude = (server: AgentHookServer, session = 'claude-parent') =>
  idleClaude(server, session, session, { pid: 4001, platform: 'linux', startTime: 'birth' })

const spooled = (payload: Record<string, unknown>) => ({
  paneKey: PANE,
  tabId: 'tab-1',
  worktreeId: 'wt-1',
  source: 'codex',
  receivedAt: Date.now(),
  payload
})

function writeSpool(userDataPath: string, contents: string): string {
  const spool = join(userDataPath, 'agent-hooks', 'spool')
  mkdirSync(spool, { recursive: true })
  const path = join(spool, 'replacement.jsonl')
  writeFileSync(path, contents)
  return path
}

/** Parks the next probe until the returned function supplies its verdict. */
function holdNextProbe(): (verdict: 'live' | 'exited') => void {
  const { promise, resolve } = Promise.withResolvers<'live' | 'exited'>()
  probe.mockImplementationOnce(() => promise)
  return resolve
}

function mobile(server: AgentHookServer) {
  return buildRuntimeMobileAgentStatus(
    null,
    {
      type: 'terminal',
      id: 'tab-1::leaf',
      parentTabId: 'tab-1',
      leafId: 'leaf',
      title: 'Claude',
      launchAgent: 'claude',
      isActive: true
    },
    null,
    null,
    () => server.getStatusSnapshot(),
    {
      getPaneKey: () => PANE,
      getLeaf: () => null,
      getTrackedTitle: () => null
    }
  )
}

function assertClaudeSession(server: AgentHookServer): void {
  expect(mobile(server)).toMatchObject({
    agentStatus: {
      agentType: 'claude',
      providerSession: { id: 'claude-parent' }
    }
  })
  const row = server.getStatusSnapshot().find((row) => row.paneKey === PANE)
  expect(row?.agentType).toBe('claude')
  if (!row?.providerSession) {
    throw new Error('Missing foreground session')
  }
  expect(getAgentResumeArgv('claude', row.providerSession)).toEqual([
    'claude',
    '--resume',
    'claude-parent'
  ])
}

describe('idle foreground process owns its provider session', () => {
  it.each(['live', 'unverifiable'] as const)(
    'rechecks prior suspension before a nested provider when the owner is now %s',
    async (verdict) => {
      const server = await startHookServer()
      await idleClaude(server)
      const emitted = vi.fn()
      server.setListener(emitted)
      emitted.mockClear()
      probe.mockImplementation(async (_identity, _read, _platform, observe) => {
        observe?.(true)
        return 'unverifiable'
      })
      await server.checkAgentPresence(PANE)
      expect(emitted.mock.lastCall?.[0].agentPresence?.suspended).toBe(true)
      probe.mockImplementation(async (_identity, _read, _platform, observe) => {
        if (verdict === 'live') {
          observe?.(false)
        }
        return verdict
      })
      await codex(server, {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'nested-codex',
        prompt: 'Background review'
      })
      expect(probe).toHaveBeenCalledTimes(2)
      assertClaudeSession(server)
      expect(emitted.mock.lastCall?.[0].agentPresence?.suspended).toBeUndefined()
    }
  )

  it.each([false, true])(
    'keeps interrupted spool replay durable (re-enable: %s)',
    async (reEnable) => {
      const directory = tempDir('idle-owner-disabled-spool-')
      const first = await startHookServer({ env: 'production', userDataPath: directory })
      await idleClaude(first)
      first.flushStatusPersistSync()
      first.stop()
      const contents = jsonl(
        spooled({ hook_event_name: 'UserPromptSubmit', session_id: 'replacement' })
      )
      const path = writeSpool(directory, contents)
      const server = await startHookServer({
        env: 'production',
        userDataPath: directory,
        statusHooksEnabled: false
      })
      const release = holdNextProbe()
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      server.setStatusHooksEnabled(true)
      expect(probe).toHaveBeenCalledTimes(1)
      server.setStatusHooksEnabled(false)
      if (reEnable) {
        server.setStatusHooksEnabled(true)
      }
      release('live')
      await vi.waitFor(() => expect(log).toHaveBeenCalled())
      expect(readFileSync(path, 'utf8')).toBe(contents)
      expect(server.getStatusSnapshot()[0].agentType).toBe('claude')
    }
  )

  it.each(['live', 'exited'] as const)(
    'orders spooled replacements after checking a hydrated %s process owner',
    async (verdict) => {
      const directory = tempDir('idle-owner-spool-')
      const first = await startHookServer({ env: 'production', userDataPath: directory })
      await idleClaude(first)
      first.flushStatusPersistSync()
      first.stop()
      probe.mockResolvedValue(verdict)
      writeSpool(
        directory,
        jsonl(
          ...['UserPromptSubmit', 'PreToolUse'].map((hookEventName) => ({
            ...spooled({
              hook_event_name: hookEventName,
              session_id: 'spooled-codex',
              prompt: 'Replacement task',
              tool_name: 'shell'
            }),
            hookEventName
          }))
        )
      )
      const restarted = await startHookServer({ env: 'production', userDataPath: directory })
      expect(restarted.getStatusSnapshot()[0]).toMatchObject({
        agentType: verdict === 'live' ? 'claude' : 'codex',
        providerSession: { id: verdict === 'live' ? 'claude-parent' : 'spooled-codex' }
      })
      expect(restarted.getStatusSnapshot()[0].prompt).toBe(
        verdict === 'live' ? 'Foreground task' : 'Replacement task'
      )
    }
  )

  it('accepts the first foreground replacement after positive suspension without claiming exit', async () => {
    const server = await startHookServer()
    await idleClaude(server)
    probe.mockImplementation(async (_identity, _read, _platform, observe) => {
      observe?.(true)
      return 'unverifiable'
    })
    const emitted = vi.fn()
    server.setListener(emitted)
    emitted.mockClear()
    await codex(server, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'foreground-codex',
      prompt: 'New foreground task'
    })
    expect(emitted.mock.calls[0]?.[0].agentPresence).toMatchObject({
      agent: 'claude',
      suspended: true
    })
    expect(emitted.mock.calls[0]?.[0].agentPresence.ended).toBeUndefined()
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      providerSession: { id: 'foreground-codex' }
    })
  })

  it.each(['done', 'working'] as const)(
    'preserves the legacy remote %s replacement policy without host support',
    async (state) => {
      const server = await startHookServer()
      const { sessionOwner: _sessionOwner, ...legacyOwner } = owner
      server.ingestRemote(
        {
          paneKey: PANE,
          agentPresence: legacyOwner,
          payload: { agentType: 'claude', state, prompt: 'Legacy owner' }
        },
        'ssh-old'
      )
      server.ingestRemote(
        {
          paneKey: PANE,
          payload: { agentType: 'codex', state: 'working', prompt: 'Replacement' }
        },
        'ssh-old'
      )
      expect(server.getStatusSnapshot()[0].agentType).toBe(state === 'done' ? 'codex' : 'claude')
      expect(probe).not.toHaveBeenCalled()
    }
  )

  it.each(['live', 'unverifiable'] as const)(
    'retains mobile and resume selection after turn completion when owner is %s',
    async (verdict) => {
      const server = await startHookServer()
      probe.mockResolvedValue(verdict)
      await idleClaude(server)
      const before = server.getStatusSnapshot()
      const emit = vi.fn()
      server.setListener(emit)
      emit.mockClear()
      for (const hook_event_name of [
        'SessionStart',
        'UserPromptSubmit',
        'PreToolUse',
        'PermissionRequest',
        'Stop'
      ]) {
        await codex(server, {
          hook_event_name,
          session_id: 'nested-codex',
          prompt: 'Background review',
          tool_name: 'shell'
        })
        assertClaudeSession(server)
        expect(server.getStatusSnapshot()).toEqual(before)
      }
      expect(probe).toHaveBeenCalledTimes(5)
      expect(emit).not.toHaveBeenCalled()
      await hookPoster(server)(
        { hook_event_name: 'PreToolUse', session_id: 'claude-parent', tool_name: 'Read' },
        { agentProcess: JSON.stringify(owner.process) }
      )
      expect(server.getStatusSnapshot()[0].prompt).toBe('Foreground task')
    }
  )

  it('accepts the first replacement hook after a positive process exit', async () => {
    const server = await startHookServer()
    await idleClaude(server)
    probe.mockResolvedValue('exited')
    await codex(server, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'replacement-codex',
      prompt: 'New foreground task'
    })
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      providerSession: { id: 'replacement-codex' },
      prompt: 'New foreground task'
    })
  })

  it('protects an old idle owner without treating elapsed time as process exit', async () => {
    const server = await startHookServer()
    await idleClaude(server)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 24 * 60 * 60 * 1000)
    await codex(server, { hook_event_name: 'UserPromptSubmit', session_id: 'nested-codex' })
    assertClaudeSession(server)
  })

  it('keeps remote ownership until its execution host reports exit, without probing locally', async () => {
    const server = await startHookServer()
    const parent = {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      source: 'claude',
      hookEventName: 'Stop',
      agentPresence: owner,
      providerSession: { key: 'session_id', id: 'claude-parent' },
      payload: { agentType: 'claude', state: 'done', prompt: 'Foreground task' }
    }
    server.ingestRemote(parent, 'ssh-a')
    const nested = {
      ...parent,
      source: 'codex',
      hookEventName: 'UserPromptSubmit',
      providerSession: { key: 'session_id', id: 'nested-codex' },
      payload: { agentType: 'codex', state: 'working', prompt: 'Background review' }
    }
    server.ingestRemote(nested, 'ssh-a')
    assertClaudeSession(server)
    expect(probe).not.toHaveBeenCalled()
    server.ingestRemote(
      {
        ...parent,
        hookEventName: 'AgentProcessExit',
        providerSessionOnly: true,
        agentPresence: { ...owner, ended: true }
      },
      'ssh-a'
    )
    server.ingestRemote({ ...nested, agentPresence: undefined }, 'ssh-a')
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      providerSession: { id: 'nested-codex' }
    })
  })

  it('does not carry a process owner into a different execution host', async () => {
    const server = await startHookServer()
    await idleClaude(server)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'codex',
        providerSession: { key: 'session_id', id: 'remote-codex' },
        payload: { agentType: 'codex', state: 'working', prompt: 'Remote task' }
      },
      'ssh-other'
    )
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'codex',
      providerSession: { id: 'remote-codex' }
    })
    expect(await server.checkAgentPresence(PANE)).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })
})

describe('a hook waiting on its owner probe', () => {
  it.each(['stop', 'restart', 'disable', 're-enable'] as const)(
    'discards an old hook when %s interrupts its owner probe',
    async (action) => {
      const server = await startHookServer()
      await idleLinuxClaude(server)
      const release = holdNextProbe()
      const pending = codex(server, {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'obsolete-codex',
        prompt: 'Obsolete turn'
      })
      await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
      if (action === 'stop' || action === 'restart') {
        server.stop()
        if (action === 'restart') {
          await server.start({ env: 'production' })
          await idleLinuxClaude(server, 'replacement-claude')
        }
      } else {
        server.setStatusHooksEnabled(false)
        if (action === 're-enable') {
          server.setStatusHooksEnabled(true)
        }
      }
      const before = server.getStatusSnapshot()
      const changed = vi.fn()
      const emitted = vi.fn()
      server.subscribeStatusChanges(changed)
      server.setListener(emitted)
      emitted.mockClear()
      release('exited')
      await pending
      expect(server.getStatusSnapshot()).toEqual(before)
      expect(changed).not.toHaveBeenCalled()
      expect(emitted).not.toHaveBeenCalled()
      if (action === 'restart' || action === 're-enable') {
        probe.mockResolvedValue('exited')
        await codex(server, {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'current-codex',
          prompt: 'Current turn'
        })
        expect(server.getStatusSnapshot()[0]).toMatchObject({
          agentType: 'codex',
          providerSession: { id: 'current-codex' }
        })
      }
    }
  )

  it('starts a new owner check after re-enabling without waiting on the discarded generation', async () => {
    const server = await startHookServer()
    await idleLinuxClaude(server)
    const release = holdNextProbe()
    const postCodex = (session: string) =>
      codex(server, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: session })
    const obsolete = postCodex('obsolete-codex')
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
    server.setStatusHooksEnabled(false)
    server.setStatusHooksEnabled(true)
    probe.mockResolvedValue('exited')
    const current = postCodex('current-codex')
    try {
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2))
      await current
      expect(server.getStatusSnapshot()[0].providerSession?.id).toBe('current-codex')
    } finally {
      release('live')
      await Promise.all([obsolete, current])
    }
    expect(server.getStatusSnapshot()[0].providerSession?.id).toBe('current-codex')
  })
})

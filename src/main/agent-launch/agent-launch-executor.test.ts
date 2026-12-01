/**
 * The executor's ordering contract, which is the defect this module exists to remove.
 *
 * The old shape created a new worktree agent-first, so its startup terminal WAS the agent and the
 * structured branch below it could not be reached for any new worktree. The assertions that matter
 * here are therefore about *order and arguments*, not just the returned mode: a structured launch
 * must create the worktree with `startupAgent: undefined`, and it must ask the host only after the
 * workspace exists.
 */

import { describe, expect, it, vi } from 'vitest'
import { executeAgentLaunch, type AgentLaunchExecution } from './agent-launch-executor'
import { AgentLaunchStructuredSessionRefusedError } from './agent-launch-surface-factories'
import type { AgentLaunchIntent, AgentLaunchResult } from '../../shared/agent-launch-intent'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { readCreatedWorkspaceLaunch } from './agent-launch-created-workspace'

function harness(options: {
  createSupport?: { supported: boolean; reason?: 'agent' | 'remote' | 'wsl' }
  createSupportThrows?: boolean
  structuredCreateError?: Error
  terminalCreateError?: Error
  deliveredMessageId?: string | null
  terminalPromptDelivered?: boolean
  /** Whether the surface reports that its typed line took the offered prompt. */
  lineCarriesPrompt?: boolean
  worktreeCreateError?: Error
  onStructuredCreate?: () => void
  onStructuredPromptDelivery?: () => void
  onSurfacePublished?: AgentLaunchExecution['onSurfacePublished']
  /** A worktree-only factory, as orchestration workers and `worktree.create` pass. */
  worktreeOnlyFactory?: boolean
}) {
  const calls: string[] = []
  const carried = (startupPrompt: string | undefined) =>
    startupPrompt && (options.lineCarriesPrompt ?? true) ? { promptRodeLaunchCommand: true } : {}
  const createWorktree = vi.fn(
    async (args: {
      create: Record<string, unknown>
      startupAgent: string | undefined
      promisedAgentChat?: boolean
      startupPrompt?: string
      onWorkspaceCreated?: (worktreeId: string) => void
    }) => {
      calls.push(`createWorktree(startupAgent=${String(args.startupAgent)})`)
      args.onWorkspaceCreated?.('wt-new')
      if (options.worktreeCreateError) {
        throw options.worktreeCreateError
      }
      return {
        worktreeId: 'wt-new',
        workspacePath: '/repo/task',
        connectionId: null,
        startupTerminalHandle: args.startupAgent ? 'term_agent_first' : undefined,
        ...carried(args.startupPrompt)
      }
    }
  )
  const createFolderWorkspace = vi.fn(async (_args: { create: Record<string, unknown> }) => {
    calls.push('createFolderWorkspace')
    return { worktreeId: 'folder:fw-new', workspacePath: '/repo/task', connectionId: null }
  })
  const createRecoveryShell = vi.fn(async (_worktreeId: string) => {
    calls.push('createRecoveryShell')
  })
  const getStructuredAgentSessionCreateSupport = vi.fn(async () => {
    calls.push('createSupport')
    if (options.createSupportThrows) {
      throw new Error('host unreachable')
    }
    return options.createSupport ?? { supported: true }
  })
  const createStructuredSession = vi.fn(async () => {
    calls.push('createStructuredSession')
    options.onStructuredCreate?.()
    if (options.structuredCreateError) {
      throw options.structuredCreateError
    }
    return { sessionId: 'sess-1', handle: 'handle_structured', fence: 4 }
  })
  const createTerminalAgent = vi.fn(async (args: { startupPrompt?: string }) => {
    calls.push('createTerminalAgent')
    if (options.terminalCreateError) {
      throw options.terminalCreateError
    }
    return { handle: 'term_1', ...carried(args.startupPrompt) }
  })
  const deliverStructuredPrompt = vi.fn(async () => {
    calls.push('deliverStructuredPrompt')
    options.onStructuredPromptDelivery?.()
    return options.deliveredMessageId === undefined ? 'msg-1' : options.deliveredMessageId
  })
  const deliverTerminalPrompt = vi.fn(async () => {
    calls.push('deliverTerminalPrompt')
    return options.terminalPromptDelivered ?? true
  })
  const runtime = { getStructuredAgentSessionCreateSupport }
  return {
    calls,
    runtime,
    createWorktree,
    createFolderWorkspace,
    createRecoveryShell,
    createStructuredSession,
    createTerminalAgent,
    deliverStructuredPrompt,
    deliverTerminalPrompt,
    run: (intent: AgentLaunchIntent) =>
      executeAgentLaunch({
        runtime,
        intent,
        surfaces: {
          createStructuredSession,
          createTerminalAgent,
          deliverStructuredPrompt,
          deliverTerminalPrompt
        },
        workspaces: options.worktreeOnlyFactory
          ? { createWorktree, createRecoveryShell }
          : { createWorktree, createFolderWorkspace, createRecoveryShell },
        ...(options.onSurfacePublished ? { onSurfacePublished: options.onSurfacePublished } : {})
      })
  }
}

const CREATE_INTENT: AgentLaunchIntent = {
  agent: 'claude',
  target: { kind: 'create-worktree', create: { repo: 'id:repo-1', name: 'task' } }
}

const CHAT_CREATE_INTENT: AgentLaunchIntent = { ...CREATE_INTENT, surface: 'chat' }

const EXISTING_CHAT: AgentLaunchIntent = {
  agent: 'claude',
  surface: 'chat',
  target: { kind: 'existing', worktree: 'wt-7' }
}

describe('a structured launch that creates its own worktree', () => {
  it('keeps its live inventory through publication and clears it before prompt delivery', async () => {
    let duringCreate: unknown
    let duringPrompt: unknown
    const h = harness({
      onStructuredCreate: () => (duringCreate = readCreatedWorkspaceLaunch(h.runtime, 'wt-new')),
      onStructuredPromptDelivery: () =>
        (duringPrompt = readCreatedWorkspaceLaunch(h.runtime, 'wt-new'))
    })
    await h.run({ ...CHAT_CREATE_INTENT, prompt: { text: 'start', delivery: 'submit' } })
    expect(duringCreate).toMatchObject({ agent: 'claude', launchId: expect.any(String) })
    expect(duringPrompt).toBeUndefined()
    expect(readCreatedWorkspaceLaunch(h.runtime, 'wt-new')).toBeUndefined()
  })

  it('recovers once and releases intent when creation fails after metadata registration', async () => {
    const failure = new Error('materialization failed')
    const h = harness({ worktreeCreateError: failure })
    await expect(h.run(CHAT_CREATE_INTENT)).rejects.toBe(failure)
    expect(h.createRecoveryShell).toHaveBeenCalledExactlyOnceWith('wt-new')
    expect(h.createStructuredSession).not.toHaveBeenCalled()
    expect(readCreatedWorkspaceLaunch(h.runtime, 'wt-new')).toBeUndefined()
  })

  it('creates the worktree with no startup agent, then asks the host, then opens a session', async () => {
    const h = harness({})
    const result = await h.run(CHAT_CREATE_INTENT)

    // The whole defect in one assertion: the worktree must not be created agent-first.
    expect(h.calls).toEqual([
      'createWorktree(startupAgent=undefined)',
      'createSupport',
      'createStructuredSession'
    ])
    expect(result.outcome).toEqual({
      kind: 'structured',
      sessionId: 'sess-1',
      handle: 'handle_structured'
    })
    expect(result.worktreeId).toBe('wt-new')
    expect(result.receipt.mode).toBe('structured')
    expect(h.createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ promisedAgentChat: true })
    )
  })

  it('refuses a chat the host cannot run, leaving the created worktree with a recovery shell', async () => {
    const h = harness({ createSupport: { supported: false, reason: 'wsl' } })
    await expect(h.run(CHAT_CREATE_INTENT)).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      message: "Chat can't start here: this workspace runs under WSL.",
      workspaceCreated: true
    })

    expect(h.calls).toEqual([
      'createWorktree(startupAgent=undefined)',
      'createSupport',
      'createRecoveryShell'
    ])
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
    expect(h.createStructuredSession).not.toHaveBeenCalled()
  })

  it('refuses a chat when the host cannot be reached at all, rather than starting a terminal', async () => {
    const h = harness({ createSupportThrows: true })
    await expect(h.run(CHAT_CREATE_INTENT)).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      workspaceCreated: true
    })
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })

  it('refuses Pi as a chat when its RPC version is unsupported', async () => {
    const h = harness({ createSupport: { supported: false, reason: 'agent' } })
    await expect(
      h.run({
        ...CHAT_CREATE_INTENT,
        agent: 'pi',
        prompt: { text: 'continue my task', delivery: 'submit' }
      })
    ).rejects.toMatchObject({ code: 'agent_launch_surface_unavailable' })
    expect(h.calls).toEqual([
      'createWorktree(startupAgent=undefined)',
      'createSupport',
      'createRecoveryShell'
    ])
    expect(h.createStructuredSession).not.toHaveBeenCalled()
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })

  it('refuses after a definitive structured refusal once the worktree exists, starting no terminal', async () => {
    const h = harness({
      structuredCreateError: new AgentLaunchStructuredSessionRefusedError(
        'structured_agent_session_unsupported',
        'unsupported'
      )
    })
    await expect(h.run(CHAT_CREATE_INTENT)).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      message: "Chat can't start here: the execution host cannot create one here.",
      workspaceCreated: true
    })

    expect(h.calls).toEqual([
      'createWorktree(startupAgent=undefined)',
      'createSupport',
      'createStructuredSession',
      'createRecoveryShell'
    ])
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })

  it.each([
    [
      'unknown chat creation',
      {
        structuredCreateError: new AgentLaunchStructuredSessionRefusedError(
          'agent_session_operation_unknown',
          'unknown'
        )
      }
    ],
    ['a host refusal', { createSupport: { supported: false, reason: 'wsl' as const } }],
    [
      'a definitive structured refusal',
      {
        structuredCreateError: new AgentLaunchStructuredSessionRefusedError(
          'structured_agent_session_unsupported',
          'unsupported'
        )
      }
    ]
  ] as const)('leaves a shell and starts no terminal agent after %s', async (_label, options) => {
    const h = harness(options)
    await expect(h.run(CHAT_CREATE_INTENT)).rejects.toThrow()
    expect(h.createRecoveryShell).toHaveBeenCalledWith('wt-new')
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })

  it('creates a folder workspace, then opens its structured session there', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      surface: 'chat',
      target: { kind: 'create-folder-workspace', create: { projectGroupId: 'group-1' } }
    })

    expect(h.calls).toEqual(['createFolderWorkspace', 'createSupport', 'createStructuredSession'])
    expect(h.createFolderWorkspace).toHaveBeenCalledWith({ create: { projectGroupId: 'group-1' } })
    expect(result.worktreeId).toBe('folder:fw-new')
    expect(result.outcome.kind).toBe('structured')
  })

  it('starts a terminal agent in a new folder workspace, not agent-first', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      target: { kind: 'create-folder-workspace', create: { projectGroupId: 'group-1' } }
    })

    expect(h.calls).toEqual(['createFolderWorkspace', 'createTerminalAgent'])
    expect(result).toMatchObject({ worktreeId: 'folder:fw-new', outcome: { kind: 'terminal' } })
  })

  it('refuses a folder create from a factory that cannot make one, before anything is created', async () => {
    const h = harness({ worktreeOnlyFactory: true })
    await expect(
      h.run({
        agent: 'claude',
        target: { kind: 'create-folder-workspace', create: { projectGroupId: 'group-1' } }
      })
    ).rejects.toThrow('agent_launch_workspace_factory_required')
    expect(h.calls).toEqual([])
  })

  it('strips a stale startupAgent out of a migrated create payload', async () => {
    const h = harness({})
    await h.run({
      agent: 'claude',
      target: {
        kind: 'create-worktree',
        // Exactly what mobile sends `worktree.create` today.
        create: { repo: 'id:repo-1', name: 'task', startupAgent: 'claude', startupDraft: 'url' }
      }
    })
    const passed = h.createWorktree.mock.calls[0]?.[0]
    expect(passed?.create).not.toHaveProperty('startupAgent')
    expect(passed?.create).not.toHaveProperty('startupDraft')
    expect(passed?.create).toMatchObject({ repo: 'id:repo-1', name: 'task' })
  })
})

describe('a launch that does not ask for a chat', () => {
  it('creates the worktree agent-first and never asks the host', async () => {
    const h = harness({})
    const result = await h.run(CREATE_INTENT)

    // Agent-first is preserved for PTY launches: it is what sequences the agent's startup command
    // behind the setup runner, so the wait-for-setup gate comes for free.
    expect(h.calls).toEqual(['createWorktree(startupAgent=claude)'])
    expect(result.outcome).toEqual({ kind: 'terminal', handle: 'term_agent_first' })
    expect(result.receipt).toMatchObject({ mode: 'terminal', reason: 'user_default' })
    expect(h.createWorktree.mock.calls[0]?.[0]).not.toHaveProperty('promisedAgentChat')
  })
})

describe('the surface a caller asks for', () => {
  const EXISTING: AgentLaunchIntent = {
    agent: 'claude',
    target: { kind: 'existing', worktree: 'wt-7' }
  }

  it('opens a chat when the caller asks for one', async () => {
    const h = harness({})
    const result = await h.run({ ...EXISTING, surface: 'chat' })
    expect(result.outcome.kind).toBe('structured')
    expect(result.receipt).toMatchObject({ mode: 'structured', reason: 'requested' })
  })

  it('opens a terminal for a request that names no surface, without asking the host', async () => {
    const h = harness({})
    const result = await h.run(EXISTING)
    expect(result.outcome.kind).toBe('terminal')
    expect(h.calls).not.toContain('createSupport')
  })

  it('opens a terminal when the caller asks for one', async () => {
    const h = harness({})
    const result = await h.run({ ...EXISTING, surface: 'terminal' })
    expect(result.outcome.kind).toBe('terminal')
    expect(result.receipt).toMatchObject({ mode: 'terminal', reason: 'requested' })
  })

  it('refuses a chat the host cannot create, starting no terminal in its place', async () => {
    const h = harness({ createSupport: { supported: false, reason: 'agent' } })
    await expect(h.run({ ...EXISTING, surface: 'chat' })).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      workspaceCreated: false
    })
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })
})

describe('a launch into a workspace that already exists', () => {
  it('opens a session without creating anything', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'codex',
      surface: 'chat',
      target: { kind: 'existing', worktree: 'wt-7' }
    })
    expect(h.calls).toEqual(['createSupport', 'createStructuredSession'])
    expect(h.createWorktree).not.toHaveBeenCalled()
    expect(result.worktreeId).toBe('wt-7')
  })

  it.each(['claude', 'grok'] as const)(
    'reuses a running %s terminal without creating or asking',
    async (agent) => {
      const h = harness({})
      const result = await h.run({
        agent,
        target: { kind: 'existing', worktree: 'wt-7' },
        reuseTerminal: { handle: 'term_live' }
      })
      expect(h.calls).toEqual([])
      expect(result.outcome).toEqual({ kind: 'terminal', handle: 'term_live' })
      expect(result.receipt).toMatchObject({ mode: 'terminal', reason: 'user_default' })
    }
  )

  it('refuses a chat that would reuse a running terminal agent', async () => {
    const h = harness({})
    await expect(
      h.run({
        ...EXISTING_CHAT,
        reuseTerminal: { handle: 'term_live' }
      })
    ).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      message: "Chat can't start here: it reuses a running terminal agent."
    })
    expect(h.calls).toEqual([])
  })
})

describe('an agent with no structured session', () => {
  it('stays a terminal without asking the host', async () => {
    const h = harness({})
    const result = await h.run({ agent: 'gemini', target: { kind: 'existing', worktree: 'wt-7' } })
    expect(h.calls).toEqual(['createTerminalAgent'])
    expect(result.receipt).toMatchObject({ mode: 'terminal', reason: 'user_default' })
  })

  it('is refused as a chat, naming why', async () => {
    const h = harness({})
    await expect(
      h.run({ agent: 'gemini', surface: 'chat', target: { kind: 'existing', worktree: 'wt-7' } })
    ).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      message: "Chat can't start here: this agent has no structured session."
    })
    expect(h.calls).toEqual([])
  })

  it('asks the host for an agent it registered beyond Claude and Codex', async () => {
    const h = harness({})
    const result = await h.run({ ...CHAT_CREATE_INTENT, agent: 'grok' })
    expect(h.calls).toEqual([
      'createWorktree(startupAgent=undefined)',
      'createSupport',
      'createStructuredSession'
    ])
    expect(result.receipt).toMatchObject({ mode: 'structured' })
  })
})

describe('the prompt receipt', () => {
  const SUBMIT = { text: 'do the thing', delivery: 'submit' } as const

  it('commits a submitted prompt to the session the launch created and names the row', async () => {
    const h = harness({})
    const result = await h.run({ ...CHAT_CREATE_INTENT, prompt: SUBMIT })

    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'journaled', messageId: 'msg-1' })
    // Delivery is sequenced after the surface exists; there is nothing to send into before that.
    expect(h.calls).toEqual([
      'createWorktree(startupAgent=undefined)',
      'createSupport',
      'createStructuredSession',
      'deliverStructuredPrompt'
    ])
    // The send carries the create's own fence; nothing re-reads the session for it.
    expect(h.deliverStructuredPrompt).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      fence: 4,
      prompt: SUBMIT
    })
  })

  it('under-claims as not delivered when nothing was committed', async () => {
    const h = harness({ deliveredMessageId: null })
    const result = await h.run({ ...CHAT_CREATE_INTENT, prompt: SUBMIT })
    // A resend costs a duplicate; claiming a row that does not exist loses the text silently.
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'not-delivered' })
  })

  it('leaves a draft with the caller, because the host has no composer to hold one', async () => {
    const h = harness({})
    const result = await h.run({
      ...CHAT_CREATE_INTENT,
      prompt: { text: 'do the thing', delivery: 'draft' }
    })
    expect(result.prompt).toEqual({ delivery: 'draft', outcome: 'not-delivered' })
    expect(h.deliverStructuredPrompt).not.toHaveBeenCalled()
  })

  it('omits the receipt when no prompt was requested', async () => {
    const h = harness({})
    expect((await h.run(CHAT_CREATE_INTENT)).prompt).toBeUndefined()
  })
})

/**
 * A terminal takes its prompt one of two ways. An agent whose CLI accepts a prompt argument is
 * offered it on the launch command, and the surface that types that line reports whether it rode;
 * everything else is written as keystrokes once the agent is ready. `claude` is argv-mode, `aider`
 * is `stdin-after-start` — the two halves of the table.
 */
describe('delivering a launch prompt to a terminal agent', () => {
  const SUBMIT = { text: 'do the thing', delivery: 'submit' } as const
  const EXISTING_TERMINAL: AgentLaunchIntent = {
    agent: 'claude',
    target: { kind: 'existing', worktree: 'wt-7' }
  }

  it('folds an argv agent’s prompt into the command that starts it, never a paste', async () => {
    const h = harness({})
    const result = await h.run({ ...EXISTING_TERMINAL, prompt: SUBMIT })

    expect(result.outcome.kind).toBe('terminal')
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    expect(h.createTerminalAgent.mock.calls[0]?.[0]).toMatchObject({
      startupPrompt: 'do the thing'
    })
    // The text was in the process's argv at exec time; a paste on top would be a second copy.
    expect(h.deliverTerminalPrompt).not.toHaveBeenCalled()
  })

  it('writes a stdin-after-start agent’s prompt into its PTY, because its CLI takes none', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'aider',
      target: { kind: 'existing', worktree: 'wt-7' },
      prompt: SUBMIT
    })

    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    expect(h.deliverTerminalPrompt).toHaveBeenCalledWith({
      handle: 'term_1',
      agent: 'aider',
      freshLaunch: true,
      prompt: SUBMIT
    })
    // Folding it into argv would have appended it as an argument the CLI does not accept.
    expect(h.createTerminalAgent.mock.calls[0]?.[0]).not.toHaveProperty('startupPrompt')
  })

  it('carries an argv prompt through an agent-first create, which builds the startup command', async () => {
    const h = harness({})
    const result = await h.run({ ...CREATE_INTENT, prompt: SUBMIT })

    expect(result.outcome).toEqual({ kind: 'terminal', handle: 'term_agent_first' })
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    expect(h.createWorktree.mock.calls[0]?.[0]).toMatchObject({
      startupAgent: 'claude',
      startupPrompt: 'do the thing'
    })
    expect(h.deliverTerminalPrompt).not.toHaveBeenCalled()
  })

  it('pastes an argv agent’s prompt after start when the surface reports its typed line could not carry it', async () => {
    const h = harness({ lineCarriesPrompt: false })
    const result = await h.run({ ...EXISTING_TERMINAL, prompt: SUBMIT })

    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    // Offered to the launch command; the surface, not the executor, decided it did not ride.
    expect(h.createTerminalAgent.mock.calls[0]?.[0]).toMatchObject({
      startupPrompt: 'do the thing'
    })
    expect(h.deliverTerminalPrompt).toHaveBeenCalledWith({
      handle: 'term_1',
      agent: 'claude',
      freshLaunch: true,
      prompt: SUBMIT
    })
  })

  it('pastes into an agent-first create’s startup terminal when its typed line could not carry the prompt', async () => {
    const h = harness({ lineCarriesPrompt: false })
    const result = await h.run({ ...CREATE_INTENT, prompt: SUBMIT })

    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    expect(h.deliverTerminalPrompt).toHaveBeenCalledWith({
      handle: 'term_agent_first',
      agent: 'claude',
      freshLaunch: true,
      prompt: SUBMIT
    })
  })

  it('writes into a reused terminal, whose process started before the launch existed', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      target: { kind: 'existing', worktree: 'wt-7' },
      reuseTerminal: { handle: 'term_existing' },
      prompt: SUBMIT
    })

    // Argv is unreachable here however argv-friendly the agent is: the process already exists.
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    expect(h.deliverTerminalPrompt).toHaveBeenCalledWith({
      handle: 'term_existing',
      agent: 'claude',
      freshLaunch: false,
      prompt: SUBMIT
    })
  })

  it('under-claims as not delivered when the write did not land', async () => {
    const h = harness({ terminalPromptDelivered: false })
    const result = await h.run({
      agent: 'aider',
      target: { kind: 'existing', worktree: 'wt-7' },
      prompt: SUBMIT
    })
    // A launch whose agent is running must not fail because its text did not; the caller resends.
    expect(result.outcome.kind).toBe('terminal')
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'not-delivered' })
  })

  it('leaves a terminal draft with the caller, because the TUI composer is not the host’s to fill', async () => {
    const h = harness({})
    const result = await h.run({
      ...CREATE_INTENT,
      prompt: { text: 'do the thing', delivery: 'draft' }
    })
    expect(result.prompt).toEqual({ delivery: 'draft', outcome: 'not-delivered' })
    expect(h.deliverTerminalPrompt).not.toHaveBeenCalled()
    // A draft must not be submitted as a turn by riding the launch command either.
    expect(h.createWorktree.mock.calls[0]?.[0]).not.toHaveProperty('startupPrompt')
  })
})

/**
 * The kind is read off the resolved workspace id. Every kind, the floating workspace included, now
 * has a directory a session can run in, so none downgrades a launch on its own.
 */
describe('a launch into an existing workspace, by workspace kind', () => {
  it('opens a structured session in the floating workspace', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      surface: 'chat',
      target: { kind: 'existing', worktree: FLOATING_TERMINAL_WORKTREE_ID }
    })

    // Why this changed: the floating workspace resolves to its configured directory, so a session
    // has somewhere to run and be filed under. Kind alone no longer downgrades a launch.
    expect(h.createStructuredSession).toHaveBeenCalled()
    expect(result.outcome).toMatchObject({ kind: 'structured' })
  })

  it('still opens a structured session in a folder workspace', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      surface: 'chat',
      target: { kind: 'existing', worktree: 'folder:fw-1' }
    })

    // A folder workspace has no git worktree either; it must not be swept up with the sentinel.
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
    expect(result.outcome).toEqual({
      kind: 'structured',
      sessionId: 'sess-1',
      handle: 'handle_structured'
    })
    expect(result.receipt).toMatchObject({ mode: 'structured' })
  })

  it('still opens a structured session in a git worktree', async () => {
    const h = harness({})
    const result = await h.run(EXISTING_CHAT)

    expect(result.outcome.kind).toBe('structured')
    expect(result.receipt).toMatchObject({ mode: 'structured' })
  })
})

/**
 * The launch inputs the host cannot derive for itself.
 *
 * The pair is deliberately asymmetric and the asymmetry is the contract: a requested `cwd` is
 * something only a terminal can apply, so it decides the route; launch arguments are a TUI concern
 * the structured providers version independently, so they do NOT decide the route and a structured
 * launch that received some has to admit it ignored them.
 */
describe('caller-supplied launch inputs', () => {
  const EXISTING = { kind: 'existing' as const, worktree: 'wt-7' }

  it('refuses a chat when the launch names a cwd', async () => {
    const h = harness({})
    // A structured session runs in its workspace, so honouring the cwd and honouring the chat are
    // mutually exclusive; the caller is told which one cannot be had.
    await expect(
      h.run({ agent: 'claude', surface: 'chat', target: EXISTING, cwd: '/repo/packages/api' })
    ).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable',
      message: "Chat can't start here: it asks to start in a folder other than its workspace."
    })
    expect(h.createStructuredSession).not.toHaveBeenCalled()
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })

  it('still opens a chat when the cwd names the workspace root', async () => {
    // The root the RPC layer resolved rides on the target, so a cwd spelled as the root is not a
    // custom directory and does not decide the route.
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      surface: 'chat',
      target: { kind: 'existing', worktree: 'wt-7', workspacePath: '/repo' },
      cwd: '/repo/'
    })
    expect(result.outcome.kind).toBe('structured')
    expect(result.receipt).toMatchObject({ mode: 'structured' })
  })

  it('refuses a chat for a subdirectory of a resolved root', async () => {
    const h = harness({})
    await expect(
      h.run({
        agent: 'claude',
        surface: 'chat',
        target: { kind: 'existing', worktree: 'wt-7', workspacePath: '/repo' },
        cwd: '/repo/packages/api'
      })
    ).rejects.toMatchObject({ code: 'agent_launch_surface_unavailable' })
  })

  it('still opens a chat when the cwd is only whitespace', async () => {
    const h = harness({})
    const result = await h.run({ agent: 'claude', surface: 'chat', target: EXISTING, cwd: '   ' })

    expect(result.outcome.kind).toBe('structured')
  })

  it('hands cwd, agentArgs and launchSource to the terminal it creates', async () => {
    const h = harness({})
    await h.run({
      agent: 'claude',
      target: EXISTING,
      cwd: '/repo/packages/api',
      agentArgs: '--model opus',
      launchSource: 'source_control_recovery'
    })

    expect(h.createTerminalAgent.mock.calls[0]?.[0]).toMatchObject({
      cwd: '/repo/packages/api',
      agentArgs: '--model opus',
      launchSource: 'source_control_recovery'
    })
  })

  it('forwards an explicit "no arguments" rather than dropping it as falsy', async () => {
    const h = harness({})
    await h.run({ agent: 'claude', target: EXISTING, agentArgs: null })

    // `null` means the caller wants none; dropping it here would silently restore the user's
    // configured default, which is the opposite of what was asked.
    expect(h.createTerminalAgent.mock.calls[0]?.[0]).toHaveProperty('agentArgs', null)
  })

  it('omits agentArgs entirely when the caller sent none, so the settings default still applies', async () => {
    const h = harness({})
    await h.run({ agent: 'claude', target: EXISTING })

    expect(h.createTerminalAgent.mock.calls[0]?.[0]).not.toHaveProperty('agentArgs')
  })

  it('warns that a structured session ignored the launch arguments, without changing the route', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      surface: 'chat',
      target: EXISTING,
      agentArgs: '--model opus'
    })

    expect(result.outcome.kind).toBe('structured')
    expect(result.warning).toContain('per-launch argument override was ignored')
  })

  it('warns when a structured session ignored an explicit "no arguments" too', async () => {
    const h = harness({})
    const result = await h.run({
      agent: 'claude',
      surface: 'chat',
      target: EXISTING,
      agentArgs: null
    })

    // The structured path reads the bypass-permissions bit from the user's SETTINGS default, so a
    // caller that asked for no arguments can still get a session with more permission than it asked
    // for. Staying silent about that is the failure mode worth a test.
    expect(result.warning).toContain('per-launch argument override was ignored')
  })

  it('leaves a structured launch unwarned when it carried no arguments at all', async () => {
    const h = harness({})
    const result = await h.run(EXISTING_CHAT)

    expect(result.warning).toBeUndefined()
  })
})

describe('the surface is published as the launch stands, before its prompt is delivered', () => {
  const PROMPTED_EXISTING: AgentLaunchIntent = {
    agent: 'claude',
    target: { kind: 'existing', worktree: 'wt-7' },
    prompt: { text: 'fix the build', delivery: 'submit' }
  }

  function publishing(options: Parameters<typeof harness>[0]) {
    const published: AgentLaunchResult[] = []
    const launch = harness({
      ...options,
      onSurfacePublished: (surface) => {
        launch.calls.push('published')
        published.push(surface)
      }
    })
    return { launch, published }
  }

  it('records a prompt still owed as unconfirmed, then delivers it', async () => {
    const { launch, published } = publishing({ lineCarriesPrompt: false })

    const result = await launch.run(PROMPTED_EXISTING)

    expect(launch.calls).toEqual(['createTerminalAgent', 'published', 'deliverTerminalPrompt'])
    expect(published).toEqual([
      {
        outcome: { kind: 'terminal', handle: 'term_1' },
        worktreeId: 'wt-7',
        receipt: result.receipt,
        // A host that stops mid-paste cannot say whether it landed, so it must not say "not sent".
        prompt: { delivery: 'submit', outcome: 'unconfirmed' }
      }
    ])
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
  })

  it('records a draft as not delivered, since the host never delivers one', async () => {
    const { launch, published } = publishing({ lineCarriesPrompt: false })

    const result = await launch.run({
      ...PROMPTED_EXISTING,
      prompt: { text: 'fix the build', delivery: 'draft' }
    })

    expect(published[0]?.prompt).toEqual({ delivery: 'draft', outcome: 'not-delivered' })
    expect(result.prompt).toEqual({ delivery: 'draft', outcome: 'not-delivered' })
  })

  it('records a prompt the launch command carried as already handed over', async () => {
    const { launch, published } = publishing({ lineCarriesPrompt: true })

    const result = await launch.run(PROMPTED_EXISTING)

    expect(published[0]?.prompt).toEqual({ delivery: 'submit', outcome: 'handed-to-terminal' })
    expect(published[0]).toEqual(result)
    expect(launch.deliverTerminalPrompt).not.toHaveBeenCalled()
  })

  it('records a chat before its first message is committed', async () => {
    const { launch, published } = publishing({})

    const result = await launch.run({ ...PROMPTED_EXISTING, surface: 'chat' })

    expect(launch.calls).toEqual([
      'createSupport',
      'createStructuredSession',
      'published',
      'deliverStructuredPrompt'
    ])
    expect(published[0]).toEqual({
      ...result,
      prompt: { delivery: 'submit', outcome: 'unconfirmed' }
    })
    expect(result.prompt).toEqual({ delivery: 'submit', outcome: 'journaled', messageId: 'msg-1' })
  })
})

describe('a new local worktree whose startup terminal did not come up', () => {
  it('opens its agent in the view a local workspace allows, as an existing one would', async () => {
    const h = harness({})
    h.createWorktree.mockImplementationOnce(async () => ({
      worktreeId: 'wt-new',
      workspacePath: '/repo/task',
      connectionId: null,
      startupTerminalHandle: undefined
    }))

    await h.run({ ...CHAT_CREATE_INTENT, agent: 'opencode' })

    expect(h.createStructuredSession).toHaveBeenCalled()
    expect(h.createTerminalAgent).not.toHaveBeenCalled()
  })
})

describe('explicit chat settlement uses resolved facts and launch effects', () => {
  const CREATE_TARGETS = ['create-worktree', 'create-folder-workspace'] as const

  it.each(CREATE_TARGETS)(
    'settles a root cwd after %s without losing launch inputs',
    async (kind) => {
      for (const cwd of ['.', '/repo/task']) {
        const h = harness({})
        const result = await h.run({
          agent: 'claude',
          surface: 'chat',
          cwd,
          target: { kind, create: {} },
          sessionOptions: { model: 'opus' },
          prompt: { text: 'do the task', delivery: 'submit' }
        })
        expect(result.outcome.kind).toBe('structured')
        expect(h.createTerminalAgent).not.toHaveBeenCalled()
      }
    }
  )

  it.each(CREATE_TARGETS)(
    'refuses a custom cwd after %s, keeping the created workspace and starting no terminal',
    async (kind) => {
      const h = harness({})
      await expect(
        h.run({
          agent: 'claude',
          surface: 'chat',
          cwd: 'packages/api',
          target: { kind, create: {} },
          sessionOptions: { model: 'opus' },
          prompt: { text: 'do the task', delivery: 'submit' }
        })
      ).rejects.toMatchObject({
        code: 'agent_launch_surface_unavailable',
        message: "Chat can't start here: it asks to start in a folder other than its workspace.",
        workspaceCreated: true
      })
      expect(h.createRecoveryShell).toHaveBeenCalledOnce()
      expect(h.createTerminalAgent).not.toHaveBeenCalled()
      expect(h.createStructuredSession).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['existing', { kind: 'existing', worktree: 'wt-7' }, false],
    ['create-worktree', { kind: 'create-worktree', create: {} }, true]
  ] as const)(
    'refuses a definitive no-session factory answer for a %s target',
    async (_label, target, workspaceCreated) => {
      const h = harness({
        structuredCreateError: new AgentLaunchStructuredSessionRefusedError(
          'structured_agent_session_unsupported',
          'unsupported'
        )
      })
      await expect(h.run({ agent: 'claude', surface: 'chat', target })).rejects.toMatchObject({
        code: 'agent_launch_surface_unavailable',
        workspaceCreated
      })
      expect(h.createTerminalAgent).not.toHaveBeenCalled()
    }
  )
})

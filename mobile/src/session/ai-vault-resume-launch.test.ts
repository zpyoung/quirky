import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import { buildAgentResumeStartupPlan } from '../../../src/shared/tui-agent-startup'
import {
  buildMobileAiVaultResumeLaunch,
  buildMobileAiVaultResumeCommand,
  createMobileAiVaultResumeMutationRegistry,
  readMobileAiVaultResumeHost,
  resolveMobileAiVaultResumePlatform,
  resumeAiVaultSessionInTerminal
} from './ai-vault-resume-launch'
import { readMobileRuntimeHostPlatform } from '../transport/mobile-runtime-host-platform'
import { RESUME_RPC_TIMEOUT_MS } from './ai-vault-resume-preparation'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'

function session(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'claude:1',
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'session 1',
    title: 'Resume me',
    cwd: '/Users/ada/repo',
    branch: 'main',
    model: null,
    filePath: '/Users/ada/.claude/session.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-06-29T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

describe('buildMobileAiVaultResumeCommand', () => {
  it.each<
    [
      string,
      Partial<AiVaultSession>,
      Omit<Parameters<typeof buildMobileAiVaultResumeCommand>[0], 'session'>,
      string
    ]
  >([
    [
      'delegates POSIX command construction to the shared AI Vault builder',
      {},
      { hostPlatform: 'darwin' },
      "cd '/Users/ada/repo' 2>/dev/null; claude --resume 'session 1'"
    ],
    // Custom OMP stores miss on an id lookup, so the transcript path must win over the id.
    [
      'resumes OMP sessions by absolute transcript path like desktop',
      {
        agent: 'omp',
        sessionId: '019f27cd-4268-7000-96e7-62f42a55c144',
        filePath: '/Users/ada/.omp/agent/sessions/repo/sess.jsonl',
        cwd: '/Users/ada/repo'
      },
      { hostPlatform: 'darwin' },
      "cd '/Users/ada/repo' 2>/dev/null; omp --resume '/Users/ada/.omp/agent/sessions/repo/sess.jsonl'"
    ],
    [
      'prefixes the session Codex home on Linux targets',
      {
        agent: 'codex',
        sessionId: 'codex-1',
        cwd: '/home/ada/repo',
        codexHome: '/home/ada/.codex'
      },
      { hostPlatform: 'linux' },
      "cd '/home/ada/repo' 2>/dev/null; CODEX_HOME='/home/ada/.codex' codex resume 'codex-1'"
    ],
    [
      'passes command overrides through to the shared builder',
      { sessionId: 'abc' },
      { hostPlatform: 'linux', commandOverride: 'claude-dev' },
      "cd '/Users/ada/repo' 2>/dev/null; claude-dev --resume 'abc'"
    ]
  ])('%s', (_name, overrides, options, command) => {
    expect(buildMobileAiVaultResumeCommand({ session: session(overrides), ...options })).toBe(
      command
    )
  })
})

describe('buildMobileAiVaultResumeLaunch', () => {
  it('routes Kimi through the resumable-agent startup plan', () => {
    // Kimi sessions are work-dir-scoped, so the cd prefix must survive the startup-plan branch.
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({
        agent: 'kimi',
        sessionId: 'session_431324d7-2165-42f0-9ecd-9f93437b3201'
      }),
      hostPlatform: 'darwin'
    })

    expect(launch).toMatchObject({
      command:
        "cd '/Users/ada/repo' 2>/dev/null; kimi '--yolo' '--session' 'session_431324d7-2165-42f0-9ecd-9f93437b3201'",
      launchConfig: { agentCommand: "kimi '--yolo'" },
      launchAgent: 'kimi'
    })
  })

  it('preserves an arbitrary OMP transcript locator for later cold resume', () => {
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({
        agent: 'omp',
        sessionId: 'omp-custom-1',
        filePath: '/custom/omp-sessions/project/session.jsonl'
      }),
      hostPlatform: 'linux',
      settings: {
        agentDefaultArgs: { omp: '--model custom' },
        agentDefaultEnv: { omp: { OMP_PROFILE: 'custom' } }
      }
    })

    expect(launch).toMatchObject({
      command:
        "cd '/Users/ada/repo' 2>/dev/null; omp '--model' 'custom' --resume '/custom/omp-sessions/project/session.jsonl'",
      env: { OMP_PROFILE: 'custom' },
      launchConfig: {
        agentCommand: "omp '--model' 'custom'",
        agentArgs: '--model custom',
        agentEnv: { OMP_PROFILE: 'custom' },
        ompResumeFilePath: '/custom/omp-sessions/project/session.jsonl'
      },
      launchAgent: 'omp'
    })

    const coldLaunch = buildAgentResumeStartupPlan({
      agent: 'omp',
      providerSession: { key: 'session_id', id: 'omp-custom-1' },
      cmdOverrides: {},
      agentArgs: launch.launchConfig?.agentArgs,
      agentEnv: launch.launchConfig?.agentEnv,
      agentCommand: launch.launchConfig?.agentCommand,
      ompResumeFilePath: launch.launchConfig?.ompResumeFilePath,
      platform: 'linux'
    })
    expect(coldLaunch).toMatchObject({
      launchCommand:
        "omp '--model' 'custom' '--resume' '/custom/omp-sessions/project/session.jsonl'",
      env: { OMP_PROFILE: 'custom' }
    })
  })

  it('uses shared TUI startup planning for default args, env, and launch config', () => {
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({
        agent: 'claude',
        sessionId: 'abc 123',
        cwd: '/Users/ada/repo'
      }),
      hostPlatform: 'darwin',
      settings: {
        agentCmdOverrides: { claude: 'claude-dev' },
        agentDefaultArgs: { claude: '--model opus' },
        agentDefaultEnv: { claude: { ANTHROPIC_BASE_URL: 'http://localhost:3000' } }
      }
    })
    expect(launch.command).toBe(
      "cd '/Users/ada/repo' 2>/dev/null; claude-dev '--model' 'opus' '--resume' 'abc 123'"
    )
    expect(launch.env).toEqual({ ANTHROPIC_BASE_URL: 'http://localhost:3000' })
    expect(launch.launchAgent).toBe('claude')
    expect(launch.launchConfig).toEqual({
      agentCommand: "claude-dev '--model' 'opus'",
      agentArgs: '--model opus',
      agentEnv: { ANTHROPIC_BASE_URL: 'http://localhost:3000' }
    })
    // Only bare real-home Codex resumes request env deletion.
    expect(launch.envToDelete).toBeUndefined()
  })

  it.each([
    ['work', '/Users/ada/.hermes/profiles/work/state.db#hermes-1'],
    ['default', '/Users/ada/.hermes/state.db#hermes-1']
  ])('resumes a Hermes chat in the %s profile that stores it', (profile, filePath) => {
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({ agent: 'hermes', sessionId: 'hermes-1', filePath }),
      hostPlatform: 'darwin'
    })

    expect(launch.command).toBe(
      `cd '/Users/ada/repo' 2>/dev/null; hermes --tui '--yolo' '-p' '${profile}' '--resume' 'hermes-1'`
    )
    expect(launch.resumeProviderSession).toEqual({
      key: 'session_id',
      id: 'hermes-1',
      transcriptPath: filePath
    })
  })

  it.each([
    {
      agent: 'cursor' as const,
      filePath: '/Users/ada/.cursor/chats/chat-1.jsonl',
      resume: "cursor-agent '--model' 'custom' '--resume' 'chat-1'",
      resumeProviderSession: { key: 'conversation_id', id: 'chat-1' }
    },
    {
      agent: 'antigravity' as const,
      filePath: '/Users/ada/.gemini/antigravity-cli/brain/chat-1/transcript_full.jsonl',
      resume: "agy '--model' 'custom' '--conversation' 'chat-1'",
      resumeProviderSession: { key: 'conversation_id', id: 'chat-1' }
    },
    {
      agent: 'pi' as const,
      filePath: '/Users/ada/.pi/chat-1.jsonl',
      resume: "pi '--model' 'custom' '--session' '/Users/ada/.pi/chat-1.jsonl'",
      resumeProviderSession: {
        key: 'session_id',
        id: 'chat-1',
        transcriptPath: '/Users/ada/.pi/chat-1.jsonl'
      }
    },
    {
      agent: 'prime-agent' as const,
      filePath: '/Users/ada/.prime/chat-1.jsonl',
      resume: "prime-agent '--model' 'custom' '--resume' '/Users/ada/.prime/chat-1.jsonl'",
      resumeProviderSession: {
        key: 'session_id',
        id: 'chat-1',
        transcriptPath: '/Users/ada/.prime/chat-1.jsonl'
      }
    }
  ])(
    'resumes $agent with its configured args, env and session link',
    ({ agent, filePath, resume, resumeProviderSession }) => {
      const launch = buildMobileAiVaultResumeLaunch({
        session: session({ agent, sessionId: 'chat-1', filePath }),
        hostPlatform: 'darwin',
        settings: {
          agentDefaultArgs: { [agent]: '--model custom' },
          agentDefaultEnv: { [agent]: { AGENT_PROFILE: 'custom' } }
        }
      })

      expect(launch).toMatchObject({
        command: `cd '/Users/ada/repo' 2>/dev/null; ${resume}`,
        env: { AGENT_PROFILE: 'custom' },
        launchConfig: { agentArgs: '--model custom', agentEnv: { AGENT_PROFILE: 'custom' } },
        launchAgent: agent,
        resumeProviderSession
      })
    }
  )

  it('starts an Antigravity IDE chat as a reference without claiming its conversation', () => {
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({
        agent: 'antigravity',
        sessionId: 'ide-1',
        filePath: '/Users/ada/.gemini/antigravity-ide/brain/ide-1/transcript_full.jsonl'
      }),
      hostPlatform: 'darwin'
    })

    expect(launch).toEqual({ command: expect.stringContaining('agy --prompt-interactive ') })
  })

  it('deletes inherited Codex homes when resuming a real-home session like desktop', () => {
    // A configured or daemon-inherited CODEX_HOME must not reroute a real-home resume.
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({ agent: 'codex', sessionId: 'codex-1', codexHome: null }),
      hostPlatform: 'darwin',
      settings: {
        agentDefaultEnv: { codex: { CODEX_HOME: '/Users/ada/.codex-pinned' } }
      }
    })
    expect(launch.command).not.toContain('CODEX_HOME=')
    expect(launch.envToDelete).toEqual(['CODEX_HOME', 'QUIRKY_CODEX_HOME'])
  })

  it('names the conversation it resumes so the host can show it before the first turn', () => {
    const codex = buildMobileAiVaultResumeLaunch({
      session: session({ agent: 'codex', sessionId: 'codex-1' }),
      hostPlatform: 'darwin'
    })
    expect(codex.resumeProviderSession).toEqual({ key: 'session_id', id: 'codex-1' })
    const omp = buildMobileAiVaultResumeLaunch({
      session: session({ agent: 'omp', sessionId: 'omp-1', filePath: '/custom/omp/s.jsonl' }),
      hostPlatform: 'linux'
    })
    expect(omp.resumeProviderSession).toEqual({ key: 'session_id', id: 'omp-1' })
  })

  it('keeps managed-home Codex resumes free of env deletion', () => {
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({
        agent: 'codex',
        sessionId: 'codex-1',
        codexHome: '/Users/ada/.quirky/codex-runtime-home/home'
      }),
      hostPlatform: 'darwin'
    })
    expect(launch.command).toContain("CODEX_HOME='/Users/ada/.quirky/codex-runtime-home/home'")
    expect(launch.envToDelete).toBeUndefined()
  })
})

const createdTab = rpcOk({
  tab: { type: 'terminal', id: 'tab-1', terminal: 'pty-1', title: 'Terminal' }
})
const inputSent = rpcOk({ send: { accepted: true } })
const timeout = { timeoutMs: RESUME_RPC_TIMEOUT_MS }

describe('resumeAiVaultSessionInTerminal', () => {
  it.each(['darwin', 'linux'] as const)(
    'lets the %s execution host select the Qoder resume command at creation',
    async (hostPlatform) => {
      const launch = buildMobileAiVaultResumeLaunch({
        session: session({ agent: 'qoder', sessionId: 'same-qoder-session' }),
        hostPlatform
      })
      const client = rpcTestClient([createdTab, inputSent])
      await resumeAiVaultSessionInTerminal(client, 'worktree-1', {
        ...launch,
        clientMutationId: 'qoder-resume',
        hostCapabilities: ['session.tabs.qoderOwnedCreate.v1']
      })
      expect(client.sendRequest).toHaveBeenCalledTimes(1)
      expect(client.sendRequest).toHaveBeenCalledWith(
        'session.tabs.createTerminal',
        expect.objectContaining({
          command: launch.command,
          launchAgent: 'qoder',
          launchConfig: launch.launchConfig
        }),
        timeout
      )
      expect(launch.command).toContain('same-qoder-session')
    }
  )

  it.each(
    [undefined, [], ['aiVault.v1']].flatMap((hostCapabilities) =>
      (['darwin', 'linux'] as const).map((hostPlatform) => ({
        hostCapabilities,
        hostPlatform
      }))
    )
  )(
    'keeps the acknowledged-create fallback on an older $hostPlatform host',
    async ({ hostCapabilities, hostPlatform }) => {
      const launch = buildMobileAiVaultResumeLaunch({
        session: session({ agent: 'qoder', sessionId: 'legacy-session' }),
        hostPlatform
      })
      const client = rpcTestClient([createdTab, inputSent])
      await resumeAiVaultSessionInTerminal(client, 'worktree-1', {
        ...launch,
        hostCapabilities,
        clientMutationId: 'same-legacy-resume'
      })
      expect(client.sendRequest).toHaveBeenCalledTimes(2)
      expect(client.sendRequest.mock.calls[0]?.[1]).not.toHaveProperty('command')
      expect(client.sendRequest.mock.calls[1]).toEqual([
        'terminal.send',
        { terminal: 'pty-1', text: launch.command, enter: true },
        timeout
      ])
    }
  )

  it('creates a fresh terminal and sends the command with Enter', async () => {
    const client = rpcTestClient([createdTab, inputSent])
    const created = {
      env: { ANTHROPIC_BASE_URL: 'http://localhost:3000' },
      envToDelete: ['CODEX_HOME', 'QUIRKY_CODEX_HOME'],
      launchConfig: {
        agentCommand: 'claude',
        agentArgs: '',
        agentEnv: { ANTHROPIC_BASE_URL: 'http://localhost:3000' }
      },
      launchAgent: 'claude' as const,
      clientMutationId: 'resume-1',
      activate: false,
      select: true,
      navigation: 'caller' as const
    }

    await expect(
      resumeAiVaultSessionInTerminal(client, 'worktree-1', {
        command: 'claude --resume abc',
        ...created
      })
    ).resolves.toMatchObject({ id: 'tab-1', terminal: 'pty-1' })
    // The timeout rejects a mid-resume socket drop instead of parking on the reconnect waiter.
    expect(client.sendRequest).toHaveBeenNthCalledWith(
      1,
      'session.tabs.createTerminal',
      { worktree: 'id:worktree-1', ...created },
      timeout
    )
    expect(client.sendRequest).toHaveBeenNthCalledWith(
      2,
      'terminal.send',
      { terminal: 'pty-1', text: 'claude --resume abc', enter: true },
      timeout
    )
  })

  it('tells the host which conversation the created pane resumes', async () => {
    const client = rpcTestClient([createdTab, inputSent])
    const launch = buildMobileAiVaultResumeLaunch({
      session: session({ agent: 'codex', sessionId: 'codex-1' }),
      hostPlatform: 'darwin'
    })

    await resumeAiVaultSessionInTerminal(client, 'worktree-1', launch)

    expect(client.sendRequest).toHaveBeenNthCalledWith(
      1,
      'session.tabs.createTerminal',
      expect.objectContaining({
        launchAgent: 'codex',
        resumeProviderSession: { key: 'session_id', id: 'codex-1' }
      }),
      timeout
    )
  })

  const untitledTab = rpcOk({ tab: { type: 'terminal', id: 'tab-1', terminal: 'pty-1' } })

  it.each([
    ['terminal creation fails', [rpcFail('no terminal')], 'no terminal'],
    [
      'the created terminal response is malformed',
      [rpcOk({ tab: { id: 'x' } })],
      'The host sent a reply this app could not read (session.tabs.createTerminal)'
    ],
    ['terminal send fails', [untitledTab, rpcFail('send failed')], 'send failed'],
    [
      'terminal send is locked',
      [untitledTab, rpcOk({ send: { accepted: false } })],
      'Terminal input is locked'
    ]
  ])('throws when %s', async (_name, replies, message) => {
    await expect(
      resumeAiVaultSessionInTerminal(rpcTestClient(replies), 'worktree-1', { command: 'command' })
    ).rejects.toThrow(message)
  })
})

describe('createMobileAiVaultResumeMutationRegistry', () => {
  it('reuses the claimed id across retries until a success releases it', () => {
    let mints = 0
    const registry = createMobileAiVaultResumeMutationRegistry((sessionId) => {
      mints += 1
      return `${sessionId}:mutation-${mints}`
    })

    expect(registry.claim('session-a')).toBe('session-a:mutation-1')
    // A failed attempt keeps the key so the host can dedup the retry.
    expect(registry.claim('session-a')).toBe('session-a:mutation-1')

    registry.releaseOnSuccess('session-a')
    // A resume after success mints fresh so the user can fork intentionally.
    expect(registry.claim('session-a')).toBe('session-a:mutation-2')
  })

  it('tracks sessions independently', () => {
    const registry = createMobileAiVaultResumeMutationRegistry((sessionId) => `${sessionId}:id`)
    expect(registry.claim('session-a')).toBe('session-a:id')
    expect(registry.claim('session-b')).toBe('session-b:id')
    registry.releaseOnSuccess('session-b')
    expect(registry.claim('session-a')).toBe('session-a:id')
  })
})

describe('resume platform helpers', () => {
  it('reads a valid host platform from status.get', () => {
    expect(readMobileRuntimeHostPlatform({ hostPlatform: 'linux' })).toBe('linux')
    expect(readMobileRuntimeHostPlatform({ hostPlatform: 'not-a-platform' })).toBeNull()
  })

  it('uses Linux/POSIX construction for SSH targets and host platform for local targets', () => {
    expect(resolveMobileAiVaultResumePlatform('ssh', 'darwin')).toBe('linux')
    expect(resolveMobileAiVaultResumePlatform('local', 'darwin')).toBe('darwin')
    expect(resolveMobileAiVaultResumePlatform('local', 'linux')).toBe('linux')
    expect(resolveMobileAiVaultResumePlatform('runtime', 'linux')).toBeNull()
  })
})

it.each([null, {}, { capabilities: 'session.tabs.qoderOwnedCreate.v1' }, { capabilities: [1] }])(
  'does not infer safe Qoder creation from unreadable host capabilities',
  (status) => {
    expect(readMobileAiVaultResumeHost(status).capabilities).toBeUndefined()
  }
)

it('reads the execution platform and advertised safe-create capability together', () => {
  expect(
    readMobileAiVaultResumeHost({
      hostPlatform: 'linux',
      capabilities: ['session.tabs.qoderOwnedCreate.v1']
    })
  ).toEqual({ platform: 'linux', capabilities: ['session.tabs.qoderOwnedCreate.v1'] })
})

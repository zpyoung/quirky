import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import {
  buildMobileAiVaultResumeLaunch,
  resumeAiVaultSessionInTerminal
} from './ai-vault-resume-launch'
import {
  prepareMobileAiVaultSessionResume,
  RESUME_RPC_TIMEOUT_MS
} from './ai-vault-resume-preparation'

const LEGACY_CODEX_HOME = '/Users/ada/Library/Application Support/quirky/codex-runtime-home/home'
const PER_ACCOUNT_HOME = '/Users/ada/Library/Application Support/quirky/codex-accounts/a/home'

function legacySession(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'codex:legacy-1',
    executionHostId: 'local',
    agent: 'codex',
    sessionId: 'legacy-1',
    title: 'Resume me',
    cwd: '/Users/ada/repo',
    branch: 'main',
    model: null,
    filePath: `${LEGACY_CODEX_HOME}/sessions/2026/07/20/rollout-a.jsonl`,
    codexHome: LEGACY_CODEX_HOME,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-07-20T00:00:00.000Z',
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

const timeout = { timeoutMs: RESUME_RPC_TIMEOUT_MS }
const declined = rpcOk({ useRealCodexHome: false })

const launchFor = (session: AiVaultSession) =>
  buildMobileAiVaultResumeLaunch({ session, hostPlatform: 'darwin' })

const prepareParams = (filePath: string, codexHome: string) => ({
  agent: 'codex',
  filePath,
  codexHome,
  executionHostId: 'local'
})

describe('prepareMobileAiVaultSessionResume', () => {
  it.each([
    {
      code: 'forbidden',
      message: "Method 'aiVault.prepareSessionResume' is not available to mobile clients"
    },
    {
      code: 'method_not_found',
      message: 'Unknown method: aiVault.prepareSessionResume'
    }
  ])('uses the legacy command and environment on old-host $code', async ({ code, message }) => {
    const legacy = legacySession()
    const client = rpcTestClient([
      rpcFail(message, code),
      rpcOk({ tab: { type: 'terminal', id: 'tab-1', terminal: 'pty-1', title: 'Terminal' } }),
      rpcOk({ send: { accepted: true } })
    ])

    const prepared = await prepareMobileAiVaultSessionResume(client, legacy)
    await resumeAiVaultSessionInTerminal(client, 'worktree-1', launchFor(prepared))

    expect(prepared).toBe(legacy)
    expect(client.sendRequest.mock.calls[1]?.[1]).not.toHaveProperty('envToDelete')
    expect(client.sendRequest).toHaveBeenNthCalledWith(
      3,
      'terminal.send',
      {
        terminal: 'pty-1',
        text: `cd '/Users/ada/repo' 2>/dev/null; CODEX_HOME='${LEGACY_CODEX_HOME}' codex '--dangerously-bypass-approvals-and-sandbox' 'resume' 'legacy-1'`,
        enter: true
      },
      timeout
    )
  })

  it('uses the real Codex home when a supported desktop requests it', async () => {
    const legacy = legacySession()
    const client = rpcTestClient([rpcOk({ useRealCodexHome: true })])

    const prepared = await prepareMobileAiVaultSessionResume(client, legacy)
    const launch = launchFor(prepared)

    expect(client.sendRequest).toHaveBeenCalledWith(
      'aiVault.prepareSessionResume',
      prepareParams(legacy.filePath, LEGACY_CODEX_HOME),
      timeout
    )
    expect(prepared).toEqual({ ...legacy, codexHome: null })
    expect(launch.command).toBe(
      "cd '/Users/ada/repo' 2>/dev/null; codex '--dangerously-bypass-approvals-and-sandbox' 'resume' 'legacy-1'"
    )
    expect(launch.envToDelete).toEqual(['CODEX_HOME', 'QUIRKY_CODEX_HOME'])
  })

  it('preserves the legacy resume path when a supported desktop declines real-home use', async () => {
    const legacy = legacySession()

    const prepared = await prepareMobileAiVaultSessionResume(rpcTestClient([declined]), legacy)
    const launch = launchFor(prepared)

    expect(prepared).toBe(legacy)
    expect(launch.command).toContain(`CODEX_HOME='${LEGACY_CODEX_HOME}'`)
    expect(launch.envToDelete).toBeUndefined()
  })

  it.each([
    { agent: 'claude' as const, codexHome: null },
    { agent: 'codex' as const, codexHome: '/Users/ada/.config/codex' },
    {
      agent: 'codex' as const,
      codexHome: PER_ACCOUNT_HOME,
      executionHostId: 'ssh:server-1' as AiVaultSession['executionHostId']
    },
    { agent: 'codex' as const, codexHome: '\\\\wsl.localhost\\Ubuntu\\home\\ada\\.codex' }
  ])('does not prepare unrepinnable session $agent at $codexHome', async (overrides) => {
    const current = legacySession(overrides)
    const client = rpcTestClient([])

    await expect(prepareMobileAiVaultSessionResume(client, current)).resolves.toBe(current)
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it('repins a per-account session to the home the host substitutes', async () => {
    const substituteHome = '/Users/ada/Library/Application Support/quirky/codex-accounts/b/home'
    const current = legacySession({ codexHome: PER_ACCOUNT_HOME })
    const client = rpcTestClient([
      rpcOk({ useRealCodexHome: false, substituteCodexHome: substituteHome })
    ])

    const prepared = await prepareMobileAiVaultSessionResume(client, current)

    expect(client.sendRequest).toHaveBeenCalledWith(
      'aiVault.prepareSessionResume',
      prepareParams(current.filePath, PER_ACCOUNT_HOME),
      timeout
    )
    expect(prepared.codexHome).toBe(substituteHome)
    expect(launchFor(prepared).command).toContain(`CODEX_HOME='${substituteHome}'`)
  })

  it.each([
    ['keeps a per-account session home when an older host sends no repin', declined],
    [
      'keeps a per-account session usable when the host cannot prepare at all',
      rpcFail('Unknown method', 'method_not_found')
    ]
  ])('%s', async (_name, reply) => {
    const current = legacySession({ codexHome: PER_ACCOUNT_HOME })

    await expect(prepareMobileAiVaultSessionResume(rpcTestClient([reply]), current)).resolves.toBe(
      current
    )
  })

  it.each([
    {
      code: 'internal_error',
      message: 'Retry resume after checking session folder permissions.'
    },
    {
      code: 'forbidden',
      message: 'Session resume is forbidden'
    }
  ])('keeps genuine server error visible: $code', async ({ code, message }) => {
    const client = rpcTestClient([rpcFail(message, code)])

    await expect(prepareMobileAiVaultSessionResume(client, legacySession())).rejects.toThrow(
      message
    )
  })

  it.each(['Request timed out: aiVault.prepareSessionResume', 'Connection interrupted'])(
    'keeps transport failure visible: %s',
    async (message) => {
      const failure = new Error(message)
      const client = rpcTestClient(() => Promise.reject(failure))

      await expect(prepareMobileAiVaultSessionResume(client, legacySession())).rejects.toBe(failure)
    }
  )
})

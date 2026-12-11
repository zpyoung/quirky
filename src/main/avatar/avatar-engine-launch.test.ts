import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { isStandaloneQuirkyConsult } from '../../shared/agent-session-brainstorm/brainstorm-read-only-policy'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { claudeProviderHandle } from '../../shared/agent-session-provider-handle-encoding'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { buildClaudePermissionCallbacks } from '../claude/claude-structured-inbound-control'
import {
  claudeSessionIdForQuirkySession,
  type ClaudeStructuredSdkOptions
} from '../claude/claude-structured-launch-resolution'
import { ClaudePromptRegistry } from '../claude/claude-structured-prompt-replies'
import { createClaudeStructuredLaunchResolver } from '../runtime/structured-agent-launch-composition.test-support'
import { avatarToolProfile, engineEligible, verifyAvatarTools } from './avatar-engine-launch'
import {
  AVATAR_TOOL_DENY_REASON,
  AVATAR_TOOL_FULL_NAME,
  bindAvatarLaunch,
  bindBotLaunch,
  resolveAvatarToolProfile,
  type AvatarLaunchRecord
} from './avatar-launch-binding'
import { AVATAR_TOOL_NAME, AVATAR_TOOL_SERVER_NAME } from './avatar-tool'

const AVATAR_SESSION = 'avatar-session-1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only the session id from the launch identity.
const IDENTITY = { sessionId: AVATAR_SESSION } as Parameters<
  ReturnType<typeof createClaudeStructuredLaunchResolver>
>[0]['identity']

function record(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch resolution reads only the id, provider, location, account home and handle chain.
  return {
    sessionId: AVATAR_SESSION,
    provider: 'claude',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'avatar-home',
      workspaceKind: 'folder'
    },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/work/.claude' },
    providerHandleChain: [],
    ...overrides
  } as AgentSessionRecord
}

function resolverFor(value: AgentSessionRecord) {
  return createClaudeStructuredLaunchResolver({
    store: { getRecord: () => value, pinLaunchDirectory: vi.fn() },
    resolveWorkspacePath: async (id) => `/profile/${id}`,
    resolveCommand: () => '/usr/local/bin/claude',
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async () => false,
    // the user's saved Arguments, which the avatar must never carry
    resolveLaunchArgs: () => ['--add-dir', '/user/extra', '--verbose-tools'],
    attachmentDirectory: '/profile/attachments'
  })
}

/** Binds a stand-in avatar whose live session is `AVATAR_SESSION`, counting each profile lookup. */
function bindAvatar(): { lookups: string[] } {
  const lookups: string[] = []
  const gate = { invoke: async () => ({ result: null }), endTurn: () => {} }
  bindAvatarLaunch({
    profileFor: (launch: AvatarLaunchRecord) => {
      lookups.push(launch.sessionId)
      return launch.sessionId === AVATAR_SESSION ? avatarToolProfile(launch.sessionId, gate) : null
    },
    isAvatarSession: (sessionId) => sessionId === AVATAR_SESSION,
    observeInit: () => {}
  })
  return { lookups }
}

function expectToolOnlyOptions(options: ClaudeStructuredSdkOptions): void {
  expect(options).toMatchObject({
    tools: [],
    strictMcpConfig: true,
    settingSources: [],
    permissionMode: 'default',
    extraArgs: { 'replay-user-messages': null }
  })
  expect(Object.keys(options.mcpServers ?? {})).toEqual([AVATAR_TOOL_SERVER_NAME])
  expect(options.mcpServers).toMatchObject({ quirky: { type: 'sdk', name: 'quirky' } })
  expect(options.plugins).toBeUndefined()
  expect(options.additionalDirectories).toBeUndefined()
  expect(Object.keys(options.extraArgs ?? {})).not.toContain('verbose-tools')
  expect(Object.keys(options.extraArgs ?? {})).not.toContain('dangerously-skip-permissions')
}

afterEach(() => {
  bindAvatarLaunch(null)
  bindBotLaunch(null)
})

describe('avatar engine launch', () => {
  it('launches the avatar on Claude with only the in-process quirky server', async () => {
    bindAvatar()
    // the user's chat default is full access; the avatar still asks, so the tool gate decides
    const launch = await resolverFor(record())({
      identity: IDENTITY,
      permissionMode: 'full-access'
    })

    expectToolOnlyOptions(launch.options)
  })

  it('resolves the profile by session id again on the relaunch after a context clear', async () => {
    const { lookups } = bindAvatar()
    const live = record({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only each link's handle.
      providerHandleChain: [
        { handle: claudeProviderHandle('provider-before-clear', 'leaf-1') }
      ] as AgentSessionRecord['providerHandleChain']
    })
    await resolverFor(live)({
      identity: {
        ...IDENTITY,
        providerHandle: claudeProviderHandle('provider-before-clear', 'leaf-1')
      }
    })

    const cleared = record({
      providerContextBoundary: { operationId: 'avatar-clear-1', afterFence: 3, clearedAt: 100 },
      providerHandleChain: []
    })
    const relaunch = await resolverFor(cleared)({ identity: IDENTITY })

    expect(lookups).toEqual([AVATAR_SESSION, AVATAR_SESSION])
    expect(relaunch.providerSessionId).toBe(
      claudeSessionIdForQuirkySession(AVATAR_SESSION, 'avatar-clear-1')
    )
    expectToolOnlyOptions(relaunch.options)
  })

  it("leaves every other chat's launch untouched", async () => {
    bindAvatar()
    const other = record({ sessionId: 'someone-else' })
    const launch = await resolverFor(other)({
      identity: { ...IDENTITY, sessionId: 'someone-else' }
    })

    expect(launch.options).not.toHaveProperty('tools')
    expect(launch.options).not.toHaveProperty('mcpServers')
    expect(launch.options.settingSources).toEqual(['user', 'project', 'local'])
    expect(launch.options.additionalDirectories).toEqual(['/user/extra', '/profile/attachments'])
  })

  it('uses the registered bot profile in the avatar home and keeps unregistered chats out', () => {
    const botSessionId = 'bot-in-avatar-home'
    const botProfile = avatarToolProfile(botSessionId, {
      invoke: async () => ({ result: null }),
      endTurn: () => {}
    })
    bindAvatarLaunch({
      isAvatarSession: (sessionId) => sessionId === AVATAR_SESSION,
      profileFor: ({ location }) => {
        if (location.workspaceId === 'avatar-home') {
          throw new Error('Reserved avatar home')
        }
        return null
      },
      observeInit: () => {}
    })
    bindBotLaunch({
      isAvatarSession: (sessionId) => sessionId === botSessionId,
      profileFor: ({ sessionId }) => (sessionId === botSessionId ? botProfile : null),
      observeInit: () => {}
    })

    expect(resolveAvatarToolProfile(record({ sessionId: botSessionId }))).toBe(botProfile)
    expect(() => resolveAvatarToolProfile(record({ sessionId: 'unregistered' }))).toThrow(
      'Reserved avatar home'
    )
  })

  it('accepts only the one avatar tool from system/init', () => {
    expect(AVATAR_TOOL_FULL_NAME).toBe(`mcp__${AVATAR_TOOL_SERVER_NAME}__${AVATAR_TOOL_NAME}`)
    expect(verifyAvatarTools([AVATAR_TOOL_FULL_NAME])).toEqual({ ok: true })
    expect(verifyAvatarTools([AVATAR_TOOL_FULL_NAME, 'Bash'])).toEqual({
      ok: false,
      extra: ['Bash'],
      missing: []
    })
    expect(verifyAvatarTools(undefined)).toEqual({
      ok: false,
      extra: [],
      missing: [AVATAR_TOOL_FULL_NAME]
    })
    expect(verifyAvatarTools([])).toMatchObject({ ok: false, missing: [AVATAR_TOOL_FULL_NAME] })
  })

  it('makes only Claude eligible', () => {
    expect(engineEligible('claude')).toBe(true)
    expect(engineEligible('codex')).toBe(false)
    expect(engineEligible('pi')).toBe(false)
  })

  it('allows the quirky tool without a prompt and denies every other tool for the avatar', async () => {
    bindAvatar()
    const prompts = new ClaudePromptRegistry()
    const emit = vi.fn()
    const { canUseTool } = buildClaudePermissionCallbacks({
      sessionId: AVATAR_SESSION,
      prompts,
      emit
    })
    const options = (toolUseID: string): Parameters<CanUseTool>[2] => ({
      requestId: `request-${toolUseID}`,
      toolUseID,
      signal: new AbortController().signal
    })

    await expect(
      canUseTool(AVATAR_TOOL_FULL_NAME, { verb: 'worktree_list', args: {} }, options('t1'))
    ).resolves.toMatchObject({ behavior: 'allow' })
    await expect(canUseTool('Bash', { command: 'rm -rf ~' }, options('t2'))).resolves.toEqual({
      behavior: 'deny',
      message: AVATAR_TOOL_DENY_REASON,
      toolUseID: 't2'
    })
    const consult = 'quirky consult codex "is this safe?"'
    // a lone `quirky consult` is approved prompt-free for any other lead chat
    expect(isStandaloneQuirkyConsult(consult)).toBe(true)
    await expect(canUseTool('Bash', { command: consult }, options('t3'))).resolves.toEqual({
      behavior: 'deny',
      message: AVATAR_TOOL_DENY_REASON,
      toolUseID: 't3'
    })
    expect(emit).not.toHaveBeenCalled()
  })
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_V2_CONTRACTS } from '../../shared/plugins/plugin-manifest'
import {
  sessionAgentsParams,
  sessionAgentsResult,
  type SessionAgentsResult
} from '../../shared/plugins/session-operations'
import type { SharedSkill, SharedSkillInventory } from '../../shared/native-chat-shared-skills'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { SessionCatalogDeps } from './plugin-session-catalog'
import {
  catalog,
  fakeSessionHost,
  OTHER_WORKTREE,
  PLUGIN_KEY,
  PROJECT,
  reviewedStartPlugin,
  WORKTREE
} from './plugin-reviewed-starts.test-support'
import { dispatchScopedSessionOperation } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'

const HOME = '/home/test'
const WORKSPACE_PATH = '/work/ws'

function skill(
  displayName: string,
  skillFilePath: string,
  patch: Partial<SharedSkill> = {}
): SharedSkill {
  return {
    key: `key:${displayName}`,
    displayName,
    frontmatterName: displayName.split(':').pop() ?? displayName,
    description: '',
    source: { kind: 'personal', label: 'Personal' },
    directoryPath: dirname(skillFilePath),
    skillFilePath,
    copies: [skillFilePath],
    contentHash: 'hash',
    shared: true,
    ...patch
  }
}

const INVENTORY: SharedSkillInventory = {
  builtAt: 1,
  skills: [
    skill('claude-native', `${HOME}/.claude/skills/claude-native/SKILL.md`),
    skill('shared-one', `${HOME}/.agents/skills/shared-one/SKILL.md`),
    skill('acme:plug', '/plugins/acme/skills/plug/SKILL.md', {
      source: { kind: 'plugin', label: 'acme' },
      pluginName: 'acme'
    }),
    skill('unshared-one', '/opt/unshared/SKILL.md', { shared: false })
  ]
}

let directory: string
let settings: Record<string, unknown>
let fake: ReturnType<typeof fakeSessionHost>
let grants: string[]
let buildInventory: ReturnType<typeof vi.fn<NonNullable<SessionCatalogDeps['buildInventory']>>>
let workspacePathImpl: (key: string) => Promise<string | null>

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'plugin-session-catalog-'))
  grants = [PROJECT]
  settings = {
    disabledTuiAgents: [],
    agentDefaultArgs: {},
    nativeChatSessionOptions: { claude: { model: 'opus-test' } }
  }
  fake = fakeSessionHost()
  fake.call.mockImplementation(async (method, params) => {
    if (method === 'preflight.detectAgents') {
      return { ok: true, result: ['claude', 'codex', 'aider'] }
    }
    if (method === 'agentSession.createSupport') {
      const agent =
        typeof params === 'object' && params !== null && 'agent' in params
          ? String(params.agent)
          : undefined
      return { ok: true, result: { supported: agent === 'claude' } }
    }
    return { ok: false, code: 'unexpected', message: method }
  })
  buildInventory = vi.fn(async () => INVENTORY)
  workspacePathImpl = async () => WORKSPACE_PATH
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

function startHost(subject = reviewedStartPlugin({ contract: false })) {
  const store = {
    getSettings: () => settings,
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({}),
    getRepos: () => [],
    getProjectGroups: () => []
  } as never
  const owner = sessionsOwner(store, {} as never, directory, fake.host, undefined, {
    buildInventory,
    workspacePath: (key: string) => workspacePathImpl(key),
    homeDir: HOME
  })
  const projectGrants = () => ({ [PLUGIN_KEY]: grants })
  return (input: unknown) =>
    dispatchScopedSessionOperation(
      subject,
      'sessions.agents',
      input,
      catalog,
      owner,
      new PluginExecutionLeaseRegistry(),
      () => {},
      undefined,
      projectGrants
    )
}

const byId = (result: SessionAgentsResult) => new Map(result.agents.map((row) => [row.id, row]))

describe('sessions.agents details', () => {
  it('answers the legacy shape without details and never scans skills', async () => {
    const result = await startHost()({ projectKey: PROJECT, workspaceId: WORKTREE })

    expect(result).toEqual({
      agents: [
        { id: 'claude', label: 'Claude', isDefault: true },
        { id: 'codex', label: 'Codex', isDefault: false },
        { id: 'aider', label: 'Aider', isDefault: false }
      ]
    })
    expect(buildInventory).not.toHaveBeenCalled()
    expect(
      fake.call.mock.calls.filter(([method]) => method === 'agentSession.createSupport')
    ).toEqual([])
  })

  it('reports default model, structured support and loadable skills per agent', async () => {
    const result = await startHost()({
      projectKey: PROJECT,
      workspaceId: WORKTREE,
      details: true
    })
    const agents = byId(sessionAgentsResult.parse(result))

    expect(buildInventory).toHaveBeenCalledWith(WORKSPACE_PATH)
    expect(agents.get('claude')).toMatchObject({
      defaultModel: 'opus-test',
      isStructuredNativeChat: true,
      skills: ['acme:plug', 'claude-native', 'shared-one']
    })
    // The host cannot open a chat for codex here, so only its native skills load.
    expect(agents.get('codex')).toMatchObject({
      defaultModel: null,
      isStructuredNativeChat: false,
      skills: ['shared-one']
    })
    expect(agents.get('aider')).toMatchObject({
      defaultModel: null,
      isStructuredNativeChat: false,
      skills: []
    })
    expect(sessionAgentsResult.parse(result).skills).toEqual([
      'acme:plug',
      'claude-native',
      'shared-one',
      'unshared-one'
    ])
  })

  it('refuses a workspace outside the granted project before scanning', async () => {
    await expect(
      startHost()({ projectKey: PROJECT, workspaceId: OTHER_WORKTREE, details: true })
    ).rejects.toThrow('scope_denied')
    expect(buildInventory).not.toHaveBeenCalled()
  })

  it('refuses a workspace on another host instead of listing local skills for it', async () => {
    workspacePathImpl = async () => {
      throw new Error('workspace_on_other_runtime')
    }
    await expect(
      startHost()({ projectKey: PROJECT, workspaceId: WORKTREE, details: true })
    ).rejects.toThrow('workspace_on_other_runtime')
    expect(buildInventory).not.toHaveBeenCalled()
  })

  it('refuses details calls when the grant was withdrawn, without scanning', async () => {
    grants = []
    await expect(
      startHost()({ projectKey: PROJECT, workspaceId: WORKTREE, details: true })
    ).rejects.toThrow('scope_denied')
    expect(buildInventory).not.toHaveBeenCalled()
  })
})

describe('sessions.catalog contract and schema', () => {
  it('advertises sessions.catalog@1 for hosts that recognize details', () => {
    expect(PLUGIN_V2_CONTRACTS.get('sessions.catalog')).toBe(1)
  })

  it('accepts details true and rejects details false in params', () => {
    expect(sessionAgentsParams.safeParse({ projectKey: PROJECT, details: true }).success).toBe(true)
    expect(sessionAgentsParams.safeParse({ projectKey: PROJECT, details: false }).success).toBe(
      false
    )
  })

  it('round-trips the detailed result shape', () => {
    const parsed = sessionAgentsResult.parse({
      agents: [
        {
          id: 'claude',
          label: 'Claude',
          isDefault: true,
          defaultModel: null,
          isStructuredNativeChat: false,
          skills: []
        }
      ],
      skills: ['shared-one']
    })
    expect(parsed.agents[0]).toMatchObject({ defaultModel: null, skills: [] })
    expect(parsed.skills).toEqual(['shared-one'])
  })
})
